// @vitest-environment node
import { TRPCError } from "@trpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  appointment: null as Record<string, unknown> | null,
  template: undefined as Record<string, unknown> | undefined,
  templateInserts: [] as unknown[],
  /** aftercare_checkins, keyed "appointmentId:day" as the unique key is. */
  rows: new Map<string, Record<string, unknown>>(),
  upserts: [] as { values: any; set: any }[],
}));

vi.mock("../db", async () => {
  const schema = await import("../../drizzle/schema");
  const db = {
    query: {
      appointments: { findFirst: async () => m.appointment ?? undefined },
      aftercareTemplates: { findFirst: async () => m.template },
    },
    insert: (table: unknown) => ({
      values: (values: any) => {
        if (table !== schema.aftercareCheckins) {
          m.templateInserts.push(values);
          return Promise.resolve([{ insertId: 1 }]);
        }
        return {
          onDuplicateKeyUpdate: async ({ set }: { set: any }) => {
            m.upserts.push({ values, set });
            const key = `${values.appointmentId}:${values.day}`;
            const existing = m.rows.get(key);
            if (existing)
              m.rows.set(key, {
                ...existing,
                state: set.state,
                note: set.note,
              });
            else
              m.rows.set(key, {
                ...values,
                createdAt: "2026-12-10 21:00:00",
              });
          },
        };
      },
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: async () =>
            [...m.rows.values()]
              .filter(r => r.appointmentId === m.appointment?.id)
              .sort((a, b) => Number(a.day) - Number(b.day)),
        }),
      }),
    }),
  };
  return { getDb: async () => db };
});

import { aftercareRouter } from "./aftercare";
import { STANDARD_PLAN_PHASES } from "../../shared/healingDay";

const caller = (id: string) =>
  aftercareRouter.createCaller({
    user: { id, role: id === "kai" ? "artist" : "client" },
    req: {},
    res: {},
  } as any);

const phases = [
  {
    id: 1,
    fromDay: 1,
    toDay: 2,
    label: "Fresh",
    instruction: "Wash.",
    sortOrder: 0,
  },
  {
    id: 2,
    fromDay: 3,
    toDay: 7,
    label: "Peeling",
    instruction: "Moisturise.",
    sortOrder: 1,
  },
];
const sitting = (o: Record<string, unknown> = {}) => ({
  id: 501,
  clientId: "sam",
  artistId: "kai",
  status: "completed",
  timeZone: "Australia/Sydney",
  // 14:00 on 10 Dec in Sydney
  startTime: "2026-12-10 00:00:00",
  endTime: "2026-12-10 03:00:00",
  completedAt: "2026-12-10 03:00:00",
  aftercareTemplateId: 7,
  ...o,
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (error) {
    expect(error).toBeInstanceOf(TRPCError);
    return (error as TRPCError).code;
  }
  return "OK";
};

let zone: string | undefined;
beforeEach(() => {
  zone = process.env.TZ;
  process.env.TZ = "UTC";
  vi.useFakeTimers({ toFake: ["Date"] });
  m.appointment = sitting();
  m.template = { id: 7, name: "Kai's plan", totalDays: 7, phases };
  m.templateInserts = [];
  m.rows = new Map();
  m.upserts = [];
});
afterEach(() => {
  vi.useRealTimers();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe("aftercare.getForBooking", () => {
  it("is day 1 on the sitting day in Sydney while the server runs in UTC", async () => {
    // 23:00 on 10 Dec in Sydney, already 10 Dec 12:00 UTC
    vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
    const plan = await caller("sam").getForBooking({ appointmentId: 501 });
    expect(plan).toMatchObject({
      upcoming: false,
      daysSince: 1,
      totalDays: 7,
      isHealed: false,
    });
  });

  it("makes a sitting finished at 23:30 local day 2 the next morning", async () => {
    m.appointment = sitting({ completedAt: "2026-12-10 12:30:00" });
    // 08:00 on 11 Dec in Sydney, still 10 Dec in UTC
    vi.setSystemTime(new Date("2026-12-10T21:00:00Z"));
    const plan = await caller("sam").getForBooking({ appointmentId: 501 });
    expect(plan?.daysSince).toBe(2);
  });

  it("is healed after the plan's last day", async () => {
    vi.setSystemTime(new Date("2026-12-17T01:00:00Z")); // day 8 in Sydney
    const plan = await caller("kai").getForBooking({ appointmentId: 501 });
    expect(plan).toMatchObject({ daysSince: 8, isHealed: true });
  });

  it("shows the plan before a confirmed sitting still to come", async () => {
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    m.appointment = sitting({ status: "confirmed", completedAt: null });
    const plan = await caller("sam").getForBooking({ appointmentId: 501 });
    expect(plan).toMatchObject({
      upcoming: true,
      daysSince: 0,
      isHealed: false,
      totalDays: 7,
      completedAt: null,
    });
    expect(plan?.template.phases).toHaveLength(2);
  });

  it("returns nothing for a confirmed sitting already over, or any other status", async () => {
    vi.setSystemTime(new Date("2026-12-11T00:00:00Z"));
    m.appointment = sitting({ status: "confirmed", completedAt: null });
    expect(
      await caller("sam").getForBooking({ appointmentId: 501 })
    ).toBeNull();
    for (const status of ["pending", "cancelled", "no-show"]) {
      m.appointment = sitting({ status, endTime: "2027-01-10 03:00:00" });
      expect(
        await caller("sam").getForBooking({ appointmentId: 501 })
      ).toBeNull();
    }
  });

  it("gives the default plan with no template, and writes nothing", async () => {
    vi.setSystemTime(new Date("2026-12-12T01:00:00Z"));
    m.template = undefined;
    const plan = await caller("sam").getForBooking({ appointmentId: 501 });
    expect(plan?.totalDays).toBe(42);
    expect(plan?.template.phases).toHaveLength(5);
    expect(plan?.template.phases[0]).toMatchObject({
      fromDay: 1,
      label: "Fresh",
    });
    expect(plan?.daysSince).toBe(3);
    // the same plan, with the same phase ids, the check-in reminders use for such an artist
    expect(plan?.template.id).toBe(0);
    expect(plan?.template.phases).toEqual(
      STANDARD_PLAN_PHASES.map(phase => ({ ...phase }))
    );
    expect(m.templateInserts).toEqual([]);
    expect(m.upserts).toEqual([]);
  });

  it("is only for the sitting's client and artist", async () => {
    vi.setSystemTime(new Date("2026-12-12T01:00:00Z"));
    expect(
      await code(caller("eve").getForBooking({ appointmentId: 501 }))
    ).toBe("FORBIDDEN");
    m.appointment = null;
    expect(
      await code(caller("sam").getForBooking({ appointmentId: 501 }))
    ).toBe("NOT_FOUND");
  });
});

describe("aftercare.checkIn", () => {
  beforeEach(() => vi.setSystemTime(new Date("2026-12-11T22:00:00Z"))); // day 3 in Sydney

  it("stores the client's answer on the day the server works out", async () => {
    const saved = await caller("sam").checkIn({
      appointmentId: 501,
      state: "red",
      note: "  a little warm  ",
      // a day sent by the client is not part of the input and is ignored
      ...({ day: 1 } as object),
    } as any);
    expect(saved).toEqual({ day: 3, state: "red" });
    expect(m.upserts[0].values).toEqual({
      appointmentId: 501,
      clientId: "sam",
      artistId: "kai",
      day: 3,
      state: "red",
      note: "a little warm",
    });
  });

  it("refuses the artist and a stranger", async () => {
    expect(
      await code(caller("kai").checkIn({ appointmentId: 501, state: "good" }))
    ).toBe("FORBIDDEN");
    expect(
      await code(caller("eve").checkIn({ appointmentId: 501, state: "good" }))
    ).toBe("FORBIDDEN");
    expect(m.upserts).toEqual([]);
  });

  it("refuses a sitting that is not finished", async () => {
    for (const status of ["confirmed", "pending", "cancelled", "no-show"]) {
      m.appointment = sitting({ status });
      expect(
        await code(caller("sam").checkIn({ appointmentId: 501, state: "good" }))
      ).toBe("CONFLICT");
    }
    expect(m.upserts).toEqual([]);
  });

  it("replaces the same day's answer instead of adding another", async () => {
    await caller("sam").checkIn({ appointmentId: 501, state: "good" });
    await caller("sam").checkIn({ appointmentId: 501, state: "worried" });
    expect(m.rows.size).toBe(1);
    expect([...m.rows.values()][0]).toMatchObject({
      day: 3,
      state: "worried",
      note: null,
    });
    expect(m.upserts[1].set).toMatchObject({ state: "worried", note: null });
  });

  it("keeps one row when two taps on the same day race", async () => {
    await Promise.all([
      caller("sam").checkIn({ appointmentId: 501, state: "good" }),
      caller("sam").checkIn({ appointmentId: 501, state: "red" }),
    ]);
    expect(m.rows.size).toBe(1);
  });

  it("refuses once the plan's last day has passed", async () => {
    vi.setSystemTime(new Date("2026-12-17T01:00:00Z")); // day 8 of 7
    expect(
      await code(caller("sam").checkIn({ appointmentId: 501, state: "good" }))
    ).toBe("CONFLICT");
    expect(m.upserts).toEqual([]);
  });

  it("refuses a note longer than 500 characters", async () => {
    expect(
      await code(
        caller("sam").checkIn({
          appointmentId: 501,
          state: "good",
          note: "x".repeat(501),
        })
      )
    ).toBe("BAD_REQUEST");
  });
});

describe("aftercare.checkIns", () => {
  beforeEach(async () => {
    vi.setSystemTime(new Date("2026-12-10T21:00:00Z")); // day 2
    await caller("sam").checkIn({ appointmentId: 501, state: "worried" });
    vi.setSystemTime(new Date("2026-12-10T12:00:00Z")); // day 1
    await caller("sam").checkIn({
      appointmentId: 501,
      state: "good",
      note: "fine",
    });
  });

  it("shows the artist the client's check-ins, day by day", async () => {
    expect(await caller("kai").checkIns({ appointmentId: 501 })).toEqual([
      {
        day: 1,
        state: "good",
        note: "fine",
        createdAt: "2026-12-10T21:00:00.000Z",
      },
      {
        day: 2,
        state: "worried",
        note: null,
        createdAt: "2026-12-10T21:00:00.000Z",
      },
    ]);
    expect(await caller("sam").checkIns({ appointmentId: 501 })).toHaveLength(
      2
    );
  });

  it("is forbidden to anyone else", async () => {
    expect(await code(caller("eve").checkIns({ appointmentId: 501 }))).toBe(
      "FORBIDDEN"
    );
  });
});
