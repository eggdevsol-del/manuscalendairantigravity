// @vitest-environment node
import { getTableConfig, MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";

/* A small model of the rows the two jobs read and write. The fake query builder answers by table, and
   reads the id a statement is about from its bound parameters, so the conditional UPDATE and the
   INSERT IGNORE behave the way MySQL would: only the first writer changes a row. */
type Sitting = {
  id: number;
  artistId: string;
  clientId: string;
  conversationId: number | null;
  status: string;
  startTime: string;
  timeZone: string;
  formsRemindedAt: string | null;
  completedAt?: string | null;
  templateId?: number | null;
};
const db = vi.hoisted(() => ({
  sittings: new Map<number, any>(),
  settings: { remindForms: 1, remindAftercare: 1, reminderHour: 7 } as any,
  pendingForms: new Map<number, number>(),
  phases: [] as any[],
  aftercareSent: [] as { appointmentId: number; phaseId: number }[],
  blocked: false,
  pushes: [] as any[],
  lines: [] as any[],
  /** Runs once a job has read its list, to model a change landing before the row lock. */
  afterList: null as null | (() => void),
  /** The artist's default aftercare template, for sittings without one of their own. */
  defaultTemplateId: null as number | null,
  /** The join condition the aftercare job picks a sitting's template with. */
  templateJoin: null as unknown,
  /** How many candidate pages the jobs read. */
  pages: 0,
}));

vi.mock("./safety", () => ({
  messagingBlocked: async () => db.blocked,
}));

vi.mock("./notify", async importOriginal => {
  const real = await importOriginal<typeof import("./notify")>();
  return {
    ...real,
    queuePush: async (_tx: unknown, input: unknown) => {
      if (db.blocked) return false;
      db.pushes.push(input);
      return true;
    },
    postSystemMessage: async (_tx: unknown, input: unknown) => {
      db.lines.push(input);
      return db.lines.length;
    },
  };
});

vi.mock("./core", async () => {
  const { MySqlDialect } = await import("drizzle-orm/mysql-core");
  const s = await import("../../drizzle/schema");
  const dialect = new MySqlDialect();
  const params = (where: unknown) => {
    try {
      return dialect.sqlToQuery(where as any).params;
    } catch {
      return [];
    }
  };
  const firstNumber = (where: unknown) =>
    params(where).find(p => typeof p === "number") as number;
  /** The id a paged read starts after: the parameter of `appointments`.`id` > ?. */
  const cursorOf = (where: unknown) => {
    try {
      const q = dialect.sqlToQuery(where as any);
      const at = q.sql.indexOf("`appointments`.`id` > ?");
      if (at < 0) return 0;
      return Number(q.params[(q.sql.slice(0, at).match(/\?/g) || []).length]);
    } catch {
      return 0;
    }
  };
  /** The window a conditional formsRemindedAt stamp may replace an older stamp before. */
  const stampBefore = (where: unknown) =>
    params(where).find(
      p => typeof p === "string" && /^\d{4}-\d\d-\d\d /.test(p)
    ) as string | undefined;

  function answer(
    table: unknown,
    joins: unknown[],
    where: unknown,
    limit: number
  ): any[] {
    let rows = read(table, joins, where);
    if (table === s.appointments && joins.length) {
      db.pages++;
      const after = cursorOf(where);
      rows = rows
        .filter(x => x.id > after)
        .sort((a, b) => a.id - b.id)
        .slice(0, limit);
    }
    if (table === s.appointments && joins.length && db.afterList) {
      const hook = db.afterList;
      db.afterList = null;
      hook();
    }
    return rows;
  }

  function read(table: unknown, joins: unknown[], where: unknown): any[] {
    const all = Array.from(db.sittings.values());
    if (table === s.appointments && joins.includes(s.aftercareTemplates))
      return Number(db.settings.remindAftercare) === 1
        ? all
            .filter(x => x.status === "completed" && x.completedAt)
            // a left join: no template of its own and no default reads as null
            .map(x => ({
              ...x,
              templateId: x.templateId ?? db.defaultTemplateId ?? null,
              reminderHour: db.settings.reminderHour,
            }))
        : [];
    if (table === s.appointments && joins.length)
      return Number(db.settings.remindForms) === 1
        ? all
            .filter(
              x =>
                x.status === "confirmed" && (db.pendingForms.get(x.id) ?? 0) > 0
            )
            .map(x => ({ ...x, reminderHour: db.settings.reminderHour }))
        : [];
    if (table === s.appointments) {
      const row = db.sittings.get(firstNumber(where));
      return row ? [{ ...row }] : [];
    }
    if (table === s.artistSettings) return [{ ...db.settings }];
    if (table === s.consentForms)
      return Array.from(
        { length: db.pendingForms.get(firstNumber(where)) ?? 0 },
        (_, i) => ({ id: i + 1 })
      );
    if (table === s.aftercarePhases) return db.phases;
    if (table === s.aftercareReminders) return db.aftercareSent;
    return [];
  }

  function select() {
    let table: unknown;
    let where: unknown;
    let limit = Infinity;
    const joins: unknown[] = [];
    const join = (t: unknown, on: unknown) => {
      joins.push(t);
      if (t === s.aftercareTemplates) db.templateJoin = on;
      return chain;
    };
    const chain: any = {
      from: (t: unknown) => ((table = t), chain),
      innerJoin: join,
      leftJoin: join,
      where: (w: unknown) => ((where = w), chain),
      orderBy: () => chain,
      limit: (n: number) => ((limit = n), chain),
      for: () => chain,
      then: (resolve: (rows: any[]) => unknown, reject: any) =>
        Promise.resolve()
          .then(() => answer(table, joins, where, limit))
          .then(resolve, reject),
    };
    return chain;
  }

  const fake = {
    select,
    update: (table: unknown) => ({
      set: (value: any) => ({
        where: async (where: unknown) => {
          const row = db.sittings.get(firstNumber(where));
          let changed = 0;
          if (table === s.appointments && row && "formsRemindedAt" in value) {
            const before = stampBefore(where);
            if (
              !row.formsRemindedAt ||
              (before && row.formsRemindedAt < before)
            ) {
              row.formsRemindedAt = value.formsRemindedAt;
              changed = 1;
            }
          }
          return [{ affectedRows: changed }];
        },
      }),
    }),
    insert: (table: unknown) => {
      const values = async (v: any) => {
        if (table !== s.aftercareReminders) return [{ affectedRows: 1 }];
        const taken = db.aftercareSent.some(
          x => x.appointmentId === v.appointmentId && x.phaseId === v.phaseId
        );
        if (taken) return [{ affectedRows: 0 }];
        db.aftercareSent.push({
          appointmentId: v.appointmentId,
          phaseId: v.phaseId,
        });
        return [{ affectedRows: 1 }];
      };
      return { ignore: () => ({ values }), values };
    },
  };
  return {
    getDb: async () => fake,
    withDatabaseTransaction: (work: (tx: unknown) => unknown) => work(fake),
  };
});

import {
  aftercarePhaseDue,
  firstSentence,
  healingDay,
  remindFormsDayBefore,
  sendAftercareCheckIns,
} from "./reminderJobs";
import {
  healingDay as sharedHealingDay,
  STANDARD_PLAN_PHASES,
} from "../../shared/healingDay";

const sitting = (over: Partial<Sitting> = {}): Sitting => ({
  id: 4,
  artistId: "artist",
  clientId: "client",
  conversationId: 12,
  status: "confirmed",
  // 10:00 am Wed 2 Dec in Brisbane
  startTime: "2026-12-02 00:00:00",
  timeZone: "Australia/Brisbane",
  formsRemindedAt: null,
  ...over,
});
const put = (row: Sitting) => db.sittings.set(row.id, row);
/** 7:00 am Tue 1 Dec in Brisbane, the day before */
const DAY_BEFORE_7AM = new Date("2026-11-30T21:00:00Z");

beforeEach(() => {
  db.sittings = new Map();
  db.settings = { remindForms: 1, remindAftercare: 1, reminderHour: 7 };
  db.pendingForms = new Map();
  db.phases = [];
  db.aftercareSent = [];
  db.blocked = false;
  db.pushes = [];
  db.lines = [];
  db.afterList = null;
  db.defaultTemplateId = null;
  db.templateJoin = null;
  db.pages = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("all off by default", () => {
  it("the new switches default to off, the morning hour to 7 and the balance link stays on", () => {
    const columns = Object.fromEntries(
      getTableConfig(schema.artistSettings).columns.map(c => [c.name, c])
    );
    expect(columns.remindForms.default).toBe(0);
    expect(columns.remindAftercare.default).toBe(0);
    expect(columns.remindQuote.default).toBe(0);
    expect(columns.reminderHour.default).toBe(7);
    expect(columns.sendAutomatedReminders.default).toBe(1);
    expect(columns.remindForms.notNull).toBe(true);
    expect(columns.reminderHour.notNull).toBe(true);
  });

  it("an artist who has not turned them on sends nothing", async () => {
    db.settings = { remindForms: 0, remindAftercare: 0, reminderHour: 7 };
    put(sitting());
    db.pendingForms.set(4, 2);
    put(
      sitting({
        id: 5,
        status: "completed",
        completedAt: "2026-11-30 21:00:00",
        templateId: 1,
      })
    );
    db.phases = [phase(1, 1, 3, "Keep it clean")];
    expect(await remindFormsDayBefore(DAY_BEFORE_7AM)).toMatchObject({
      sent: 0,
    });
    expect(await sendAftercareCheckIns(DAY_BEFORE_7AM)).toMatchObject({
      sent: 0,
    });
    expect(db.pushes).toEqual([]);
    expect(db.lines).toEqual([]);
  });

  it("the unique key is in the schema the migration creates", () => {
    const config = getTableConfig(schema.aftercareReminders);
    expect(config.name).toBe("aftercare_reminders");
    expect(
      config.uniqueConstraints.map(u => [u.name, u.columns.map(c => c.name)])
    ).toEqual([["aftercare_reminder_once", ["appointmentId", "phaseId"]]]);
  });
});

describe("forms, the day before", () => {
  beforeEach(() => {
    put(sitting());
    db.pendingForms.set(4, 2);
  });

  it("reminds once, from 7 am the day before on the sitting's clock, with a line and a push", async () => {
    expect(
      await remindFormsDayBefore(new Date("2026-11-30T20:55:00Z"))
    ).toMatchObject({ sent: 0 });
    expect(await remindFormsDayBefore(DAY_BEFORE_7AM)).toMatchObject({
      sent: 1,
    });
    expect(db.sittings.get(4).formsRemindedAt).toBe("2026-11-30 21:00:00");
    expect(db.lines).toEqual([
      expect.objectContaining({
        conversationId: 12,
        senderId: "artist",
        text: "Day-before reminder sent: 2 forms to sign before the sitting on Wed 2 Dec, 10:00 am.",
        metadata: {
          type: "forms_reminder",
          appointmentId: 4,
          pendingForms: 2,
          automatic: true,
        },
      }),
    ]);
    expect(db.pushes).toEqual([
      expect.objectContaining({
        toUserId: "client",
        fromUserId: "artist",
        title: "Forms to sign",
        body: "You have 2 forms to sign before your sitting tomorrow at 10:00 am.",
        url: "/projects/12?session=4&action=forms",
      }),
    ]);
    // every later tick leaves it alone
    await remindFormsDayBefore(new Date(+DAY_BEFORE_7AM + 5 * 60000));
    await remindFormsDayBefore(new Date(+DAY_BEFORE_7AM + 6 * 3600000));
    expect(db.pushes).toHaveLength(1);
  });

  it("is not sent after a manual Remind them in the two days before the sitting", async () => {
    // 1:00 pm Mon 30 Nov in Brisbane, for the sitting on Wed 2 Dec
    db.sittings.get(4).formsRemindedAt = "2026-11-30 03:00:00";
    expect(await remindFormsDayBefore(DAY_BEFORE_7AM)).toMatchObject({
      sent: 0,
    });
    // even late the night before the window began, it counts: 12:00 am Mon 30 Nov
    db.sittings.get(4).formsRemindedAt = "2026-11-29 14:00:00";
    expect(await remindFormsDayBefore(DAY_BEFORE_7AM)).toMatchObject({
      sent: 0,
    });
    expect(db.pushes).toEqual([]);
  });

  it("a moved sitting is reminded the day before its new date, though it was reminded for the old one", async () => {
    // reminded the day before its old date, weeks ago, then moved to Wed 2 Dec
    db.sittings.get(4).formsRemindedAt = "2026-11-09 21:00:00";
    expect(await remindFormsDayBefore(DAY_BEFORE_7AM)).toMatchObject({
      sent: 1,
    });
    expect(db.sittings.get(4).formsRemindedAt).toBe("2026-11-30 21:00:00");
    expect(db.pushes).toHaveLength(1);
    // and only once
    await remindFormsDayBefore(new Date(+DAY_BEFORE_7AM + 5 * 60000));
    expect(db.pushes).toHaveLength(1);
  });

  it("never in the night: from the hour until 9 pm, then not at all", async () => {
    // 10:30 pm Tue 1 Dec in Brisbane, the night before
    expect(
      await remindFormsDayBefore(new Date("2026-12-01T12:30:00Z"))
    ).toMatchObject({ sent: 0 });
    // 8:55 pm still goes
    db.sittings.set(4, sitting({ id: 4 }));
    expect(
      await remindFormsDayBefore(new Date("2026-12-01T10:55:00Z"))
    ).toMatchObject({ sent: 1 });
  });

  it("a sitting confirmed late the night before is not reminded overnight or on the day", async () => {
    // 11:20 pm Tue 1 Dec in Brisbane, then 2:00 am and 7:00 am Wed 2 Dec
    for (const at of [
      "2026-12-01T13:20:00Z",
      "2026-12-01T16:00:00Z",
      "2026-12-01T21:00:00Z",
    ])
      await remindFormsDayBefore(new Date(at));
    expect(db.pushes).toEqual([]);
    expect(db.sittings.get(4).formsRemindedAt).toBeNull();
  });

  it("pages through every candidate, however many", async () => {
    for (const id of [5, 6, 7, 8, 9]) {
      put(sitting({ id }));
      db.pendingForms.set(id, 1);
    }
    expect(
      await remindFormsDayBefore(DAY_BEFORE_7AM, { pageSize: 2 })
    ).toMatchObject({ sent: 6 });
    expect(db.pages).toBe(4);
  });

  it("a Remind them that lands between the list and the lock wins: no second reminder", async () => {
    // forms.remind stamps the row just after the job has read its list
    db.afterList = () => {
      db.sittings.get(4).formsRemindedAt = "2026-11-30 20:59:59";
    };
    expect(await remindFormsDayBefore(DAY_BEFORE_7AM)).toMatchObject({
      sent: 0,
      skipped: 1,
    });
    expect(db.pushes).toEqual([]);
  });

  it("two runs at once send one reminder: the conditional stamp is the claim", async () => {
    const results = await Promise.all([
      remindFormsDayBefore(DAY_BEFORE_7AM),
      remindFormsDayBefore(DAY_BEFORE_7AM),
    ]);
    expect(results.map(r => r.sent).sort()).toEqual([0, 1]);
    expect(db.pushes).toHaveLength(1);
    expect(db.lines).toHaveLength(1);
  });

  it("follows the artist's hour on the sitting's clock, Perth here", async () => {
    db.settings.reminderHour = 9;
    // 10:00 am Wed 2 Dec in Perth (UTC+8)
    db.sittings.set(
      4,
      sitting({ startTime: "2026-12-02 02:00:00", timeZone: "Australia/Perth" })
    );
    // 8:55 am Tue 1 Dec in Perth
    expect(
      await remindFormsDayBefore(new Date("2026-12-01T00:55:00Z"))
    ).toMatchObject({ sent: 0 });
    expect(
      await remindFormsDayBefore(new Date("2026-12-01T01:00:00Z"))
    ).toMatchObject({ sent: 1 });
  });

  it("only on the day before: not two days out, and not on the morning of the sitting", async () => {
    // 7:00 am Mon 30 Nov in Brisbane, two days out
    expect(
      await remindFormsDayBefore(new Date("2026-11-29T21:00:00Z"))
    ).toMatchObject({ sent: 0 });
    // 7:00 am Wed 2 Dec, the day itself
    expect(
      await remindFormsDayBefore(new Date("2026-12-01T21:00:00Z"))
    ).toMatchObject({ sent: 0 });
    expect(db.pushes).toEqual([]);
  });

  it("skips a sitting whose forms are all signed, one no longer confirmed, and a blocked client", async () => {
    db.pendingForms.set(4, 0);
    await remindFormsDayBefore(DAY_BEFORE_7AM);
    db.pendingForms.set(4, 1);
    db.sittings.get(4).status = "cancelled";
    await remindFormsDayBefore(DAY_BEFORE_7AM);
    db.sittings.get(4).status = "confirmed";
    db.blocked = true;
    await remindFormsDayBefore(DAY_BEFORE_7AM);
    expect(db.pushes).toEqual([]);
    expect(db.lines).toEqual([]);
    // nothing was stamped, so the artist can still remind them by hand
    expect(db.sittings.get(4).formsRemindedAt).toBeNull();
  });

  it("an artist who turns it off after the list was read sends nothing", async () => {
    db.afterList = () => {
      db.settings.remindForms = 0;
    };
    expect(await remindFormsDayBefore(DAY_BEFORE_7AM)).toMatchObject({
      sent: 0,
      skipped: 1,
    });
    expect(db.pushes).toEqual([]);
  });

  it("says one form, and opens the forms from Home when the sitting has no thread", async () => {
    db.pendingForms.set(4, 1);
    db.sittings.get(4).conversationId = null;
    await remindFormsDayBefore(DAY_BEFORE_7AM);
    expect(db.lines).toEqual([]);
    expect(db.pushes[0]).toMatchObject({
      body: "You have 1 form to sign before your sitting tomorrow at 10:00 am.",
      url: "/home?action=forms",
    });
  });
});

function phase(id: number, fromDay: number, toDay: number, label: string) {
  return {
    id,
    templateId: 1,
    fromDay,
    toDay,
    label,
    instruction: `${label} today. Wash gently twice a day.`,
  };
}

describe("aftercare check-ins", () => {
  beforeEach(() => {
    db.phases = [
      phase(1, 1, 3, "Keep it clean"),
      phase(2, 4, 14, "Peeling"),
      phase(3, 15, 42, "Settling in"),
    ];
    // finished 3:00 pm Tue 1 Dec in Brisbane: day 1
    put(
      sitting({
        status: "completed",
        completedAt: "2026-12-01 05:00:00",
        templateId: 1,
      })
    );
  });

  it("sends each phase once, as it begins, within the reminder hours on the sitting's clock", async () => {
    await sendAftercareCheckIns(new Date("2026-12-01T05:05:00Z"));
    expect(db.pushes).toEqual([
      expect.objectContaining({
        toUserId: "client",
        fromUserId: "artist",
        title: "Day 1: Keep it clean",
        body: "Keep it clean today.",
        url: "/projects/12?session=4&action=aftercare",
        data: expect.objectContaining({
          type: "aftercare_checkin",
          appointmentId: 4,
          phaseId: 1,
          day: 1,
        }),
      }),
    ]);
    // the rest of phase one: nothing more
    await sendAftercareCheckIns(new Date("2026-12-01T05:10:00Z"));
    await sendAftercareCheckIns(new Date("2026-12-02T21:00:00Z"));
    expect(db.pushes).toHaveLength(1);
    // day 4 is Fri 4 Dec on the sitting's clock: nothing at 6:55 am, sent from 7 am
    await sendAftercareCheckIns(new Date("2026-12-03T20:55:00Z"));
    expect(db.pushes).toHaveLength(1);
    await sendAftercareCheckIns(new Date("2026-12-03T21:00:00Z"));
    await sendAftercareCheckIns(new Date("2026-12-04T05:00:00Z"));
    expect(db.pushes.map(p => p.title)).toEqual([
      "Day 1: Keep it clean",
      "Day 4: Peeling",
    ]);
    expect(db.aftercareSent).toEqual([
      { appointmentId: 4, phaseId: 1 },
      { appointmentId: 4, phaseId: 2 },
    ]);
  });

  it("turned on part-way through a phase, sends nothing for it: day 23 of a phase from day 15", async () => {
    // 4:00 pm Wed 23 Dec in Brisbane is day 23
    await sendAftercareCheckIns(new Date("2026-12-23T06:00:00Z"));
    expect(db.pushes).toEqual([]);
    expect(db.aftercareSent).toEqual([]);
  });

  it("a phase missed on its first day still goes the day after, and no later", async () => {
    // 4:00 pm Wed 16 Dec in Brisbane is day 16; the phase began on day 15
    await sendAftercareCheckIns(new Date("2026-12-16T06:00:00Z"));
    expect(db.pushes.map(p => p.title)).toEqual(["Day 16: Settling in"]);
    db.pushes = [];
    db.aftercareSent = [];
    // day 17 is too late
    await sendAftercareCheckIns(new Date("2026-12-17T06:00:00Z"));
    expect(db.pushes).toEqual([]);
  });

  it("is never sent overnight: a sitting finished late hears about it the next morning", async () => {
    // finished 10:00 pm Tue 1 Dec in Brisbane
    db.sittings.get(4).completedAt = "2026-12-01 12:00:00";
    await sendAftercareCheckIns(new Date("2026-12-01T12:05:00Z"));
    await sendAftercareCheckIns(new Date("2026-12-01T18:00:00Z")); // 4 am
    expect(db.pushes).toEqual([]);
    // 7 am Wed 2 Dec is day 2 on the plan; phase one, missed overnight, goes then
    await sendAftercareCheckIns(new Date("2026-12-01T21:00:00Z"));
    expect(db.pushes.map(p => p.title)).toEqual(["Day 2: Keep it clean"]);
  });

  it("names the day the plan it opens shows", async () => {
    // finished 3:00 pm Mon 30 Nov in Brisbane; a phase begins on day 3
    db.sittings.get(4).completedAt = "2026-11-30 05:00:00";
    db.phases = [phase(1, 1, 2, "Fresh"), phase(2, 3, 14, "Settling")];
    db.aftercareSent = [{ appointmentId: 4, phaseId: 1 }];
    // 9:00 pm Tue 1 Dec: day 2 on the plan, so no day 3 note
    await sendAftercareCheckIns(new Date("2026-12-01T11:00:00Z"));
    expect(db.pushes).toEqual([]);
    // 7:00 am Wed 2 Dec: only 40 hours on, but day 3 on the plan, and in the note
    await sendAftercareCheckIns(new Date("2026-12-01T21:00:00Z"));
    expect(db.pushes.map(p => p.title)).toEqual(["Day 3: Settling"]);
  });

  it("an artist who turns it off during a run sends nothing more", async () => {
    db.afterList = () => {
      db.settings.remindAftercare = 0;
    };
    expect(
      await sendAftercareCheckIns(new Date("2026-12-01T05:05:00Z"))
    ).toMatchObject({ sent: 0, skipped: 1 });
    expect(db.pushes).toEqual([]);
    expect(db.aftercareSent).toEqual([]);
  });

  it("a sitting no longer completed, or completed again later, since the list was read gets nothing", async () => {
    db.afterList = () => {
      db.sittings.get(4).status = "confirmed";
    };
    await sendAftercareCheckIns(new Date("2026-12-01T05:05:00Z"));
    db.sittings.get(4).status = "completed";
    db.afterList = () => {
      db.sittings.get(4).completedAt = "2026-12-01 05:04:00";
    };
    await sendAftercareCheckIns(new Date("2026-12-01T05:05:00Z"));
    expect(db.pushes).toEqual([]);
    expect(db.aftercareSent).toEqual([]);
  });

  it("a sitting with no template of its own follows the artist's default, as the plan does", async () => {
    db.sittings.get(4).templateId = null;
    db.defaultTemplateId = 1;
    await sendAftercareCheckIns(new Date("2026-12-01T05:05:00Z"));
    expect(db.pushes.map(p => p.title)).toEqual(["Day 1: Keep it clean"]);
    const { sql } = new MySqlDialect().sqlToQuery(db.templateJoin as SQL);
    expect(sql).toContain("COALESCE(");
    expect(sql).toContain("t.isDefault = 1");
    expect(sql).toContain("`appointments`.`aftercareTemplateId`");
  });

  it("an artist with no template at all follows the standard plan the client is shown", async () => {
    db.sittings.get(4).templateId = null;
    db.defaultTemplateId = null;
    await sendAftercareCheckIns(new Date("2026-12-01T05:05:00Z"));
    expect(db.pushes).toEqual([
      expect.objectContaining({
        title: `Day 1: ${STANDARD_PLAN_PHASES[0].label}`,
        data: expect.objectContaining({ phaseId: -1, day: 1 }),
      }),
    ]);
    expect(db.aftercareSent).toEqual([{ appointmentId: 4, phaseId: -1 }]);
    // sent once
    await sendAftercareCheckIns(new Date("2026-12-01T05:10:00Z"));
    expect(db.pushes).toHaveLength(1);
    // the standard plan's second phase begins on day 3
    await sendAftercareCheckIns(new Date("2026-12-03T05:00:00Z"));
    expect(db.pushes.map(p => p.data.phaseId)).toEqual([-1, -2]);
  });

  it("counts the day as the plan the client opens does", () => {
    const completed = new Date("2026-12-10T23:30:00Z");
    const now = new Date("2026-12-11T22:00:00Z");
    expect(healingDay(now, completed, "Australia/Sydney")).toBe(
      sharedHealingDay(
        { completedAt: "2026-12-10 23:30:00", timeZone: "Australia/Sydney" },
        42,
        now
      )?.day
    );
  });

  it("pages through every completed sitting, however many", async () => {
    for (const id of [5, 6, 7, 8, 9])
      put(
        sitting({
          id,
          status: "completed",
          completedAt: "2026-12-01 05:00:00",
          templateId: 1,
        })
      );
    expect(
      await sendAftercareCheckIns(new Date("2026-12-01T05:05:00Z"), {
        pageSize: 2,
      })
    ).toMatchObject({ sent: 6 });
    expect(db.pages).toBe(4);
  });

  it("two runs at once send a phase once: the unique key is the claim", async () => {
    const results = await Promise.all([
      sendAftercareCheckIns(new Date("2026-12-01T05:05:00Z")),
      sendAftercareCheckIns(new Date("2026-12-01T05:05:00Z")),
    ]);
    expect(results.map(r => r.sent).sort()).toEqual([0, 1]);
    expect(db.pushes).toHaveLength(1);
  });

  it("a blocked client gets nothing, and the phase is not tried again", async () => {
    db.blocked = true;
    expect(
      await sendAftercareCheckIns(new Date("2026-12-01T05:05:00Z"))
    ).toMatchObject({ sent: 0, skipped: 1 });
    expect(db.pushes).toEqual([]);
    expect(db.aftercareSent).toHaveLength(1);
  });

  it("stops when the plan ends", () => {
    const completed = new Date("2026-12-01T05:00:00Z");
    const last = [phase(4, 42, 42, "Healed")];
    // day 42: 8 am Mon 11 Jan in Brisbane
    expect(
      aftercarePhaseDue(
        new Date("2027-01-10T22:00:00Z"),
        completed,
        "Australia/Brisbane",
        7,
        last
      )
    ).toMatchObject({ day: 42, phase: { id: 4 } });
    // day 43
    expect(
      aftercarePhaseDue(
        new Date("2027-01-11T22:00:00Z"),
        completed,
        "Australia/Brisbane",
        7,
        last
      )
    ).toBeNull();
  });

  it("keeps to the hours on the sitting's clock, in Auckland here", () => {
    // finished 11:30 pm Tue 1 Dec in Auckland (NZDT, UTC+13)
    const completed = new Date("2026-12-01T10:30:00Z");
    // 6:55 am Wed 2 Dec there: not yet
    expect(
      aftercarePhaseDue(
        new Date("2026-12-01T17:55:00Z"),
        completed,
        "Pacific/Auckland",
        7,
        db.phases
      )
    ).toBeNull();
    // 9 am Wed 2 Dec there: day 2 of the plan on that clock, nine and a half hours on
    expect(
      aftercarePhaseDue(
        new Date("2026-12-01T20:00:00Z"),
        completed,
        "Pacific/Auckland",
        7,
        db.phases
      )
    ).toMatchObject({ day: 2, phase: { id: 1 } });
    // 9 pm there: stopped for the night
    expect(
      aftercarePhaseDue(
        new Date("2026-12-02T08:00:00Z"),
        completed,
        "Pacific/Auckland",
        7,
        db.phases
      )
    ).toBeNull();
  });
});

describe("firstSentence", () => {
  it("takes the first sentence and keeps a long one short", () => {
    expect(firstSentence("Wash it gently. Then pat dry.")).toBe(
      "Wash it gently."
    );
    expect(firstSentence("  No full stop here  ")).toBe("No full stop here");
    expect(firstSentence("x".repeat(200), 20)).toHaveLength(20);
  });
});
