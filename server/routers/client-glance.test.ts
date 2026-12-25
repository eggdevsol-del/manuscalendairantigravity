// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { getTableColumns } from "drizzle-orm";
import {
  fakeDatabase,
  renderWhere,
  type FakeDatabase,
} from "../services/whereTestKit";
import { firstLineOf, stylesOf } from "../../shared/clientGlance";

const m = vi.hoisted(() => ({
  fake: null as unknown as FakeDatabase,
  db: null as unknown,
  related: {} as Record<string, string[]>,
  /** The columns of every read of the messages table. */
  messageReads: [] as string[][],
  /** The row limit of every read of the messages table; null for a read with none. */
  messageLimits: [] as (number | null)[],
}));
vi.mock("../services/core", () => ({
  getDb: async () => m.db,
  withDatabaseTransaction: (work: (db: unknown) => Promise<unknown>) =>
    m.fake.transaction(work as any),
}));
vi.mock("../db", () => ({ getDb: async () => m.db }));
vi.mock("../services/safety", () => ({ messagingBlocked: async () => false }));
vi.mock("../services/pushService", () => ({
  hasActiveSubscription: async () => false,
}));
vi.mock("../services/rescheduledSittings", () => ({
  rescheduledSittingIds: async () => new Set<number>(),
}));
vi.mock("../services/userService", () => ({
  hasClientRelationship: async (_db: unknown, artistId: string, id: string) =>
    (m.related[artistId] ?? []).includes(id),
}));

import { projectsRouter } from "./projects";

const HOUR = 3600_000;
/** "Now" for the test running: read once per test, so a stamp built twice is the same stamp even
 *  when the clock ticks past a second in between. */
let base = Date.now();
beforeEach(() => {
  base = Date.now();
});
/** A database time this many hours from now ("YYYY-MM-DD HH:MM:SS", UTC). */
const at = (hours: number) =>
  new Date(base + hours * HOUR).toISOString().slice(0, 19).replace("T", " ");
const isoAt = (stamp: string) => `${stamp.replace(" ", "T")}.000Z`;

const user = (id: string, role = "client") => ({
  id,
  name: id,
  email: `${id}@example.com`,
  phone: "0400 000 000",
  avatar: null,
  birthday: null,
  role,
});
const sitting = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  artistId: "artist",
  clientId: "mia",
  conversationId: 1,
  title: `Session ${id}`,
  projectName: "Fern sleeve",
  startTime: at(48),
  endTime: at(52),
  timeZone: "Australia/Brisbane",
  status: "confirmed",
  totalExpectedAmountCents: 80000,
  totalPaidAmountCents: 20000,
  remainingBalanceCents: 60000,
  paymentStatus: "deposit_paid",
  ...over,
});

function world(tables: Record<string, Record<string, unknown>[]> = {}) {
  m.fake = fakeDatabase(
    {
      users: [
        user("artist", "artist"),
        user("other-artist", "artist"),
        user("mia"),
        user("noah"),
      ],
      conversations: [
        { id: 1, artistId: "artist", clientId: "mia" },
        { id: 2, artistId: "other-artist", clientId: "mia" },
        { id: 3, artistId: "artist", clientId: "noah" },
      ],
      artistSettings: [
        { id: 1, userId: "artist", timeZone: "Australia/Perth" },
        { id: 2, userId: "other-artist", timeZone: "Pacific/Auckland" },
      ],
      client_tags: [],
      client_notes: [],
      appointments: [],
      consent_forms: [],
      leads: [],
      sessionPlans: [],
      payment_requests: [],
      reschedule_requests: [],
      messages: [],
      ...tables,
    },
    schema
  );
  // record which columns each messages read asks for and how many rows it may return, and order
  // its rows the way MySQL would (the fake database leaves orderBy to the caller)
  const base = m.fake.db;
  const keyOf = new Map(
    Object.entries(getTableColumns(schema.messages)).map(
      ([key, column]) => [column.name, key] as const
    )
  );
  m.db = {
    ...base,
    select: (fields?: Record<string, unknown>) => {
      const chain = base.select(fields);
      return {
        from: (table: unknown) => {
          if (table !== schema.messages) return chain.from(table);
          m.messageReads.push(Object.keys(fields ?? {}));
          const read = m.messageLimits.push(null) - 1;
          const inner = chain.from(table);
          let order: { key: string; dir: number }[] = [];
          const sortTable = () => {
            const rows = m.fake.tables.messages ?? [];
            rows.sort((a, b) => {
              for (const { key, dir } of order) {
                const x = String(a[key] ?? ""),
                  y = String(b[key] ?? "");
                if (key === "id" && a.id !== b.id) return (a.id - b.id) * dir;
                if (x !== y) return (x < y ? -1 : 1) * dir;
              }
              return 0;
            });
          };
          const wrapped: any = {
            where: (c: unknown) => {
              inner.where(c);
              return wrapped;
            },
            orderBy: (...columns: any[]) => {
              order = columns.map(c => {
                const [, name, dir] = /`(\w+)` (asc|desc)$/.exec(
                  renderWhere(c).sql
                )!;
                return {
                  key: keyOf.get(name) ?? name,
                  dir: dir === "desc" ? -1 : 1,
                };
              });
              return wrapped;
            },
            limit: (n: number) => {
              m.messageLimits[read] = n;
              sortTable();
              return inner.limit(n);
            },
            then: (ok: any, fail?: any) => {
              sortTable();
              return inner.then(ok, fail);
            },
          };
          return wrapped;
        },
      };
    },
  };
}
const card = (artist = "artist", clientId = "mia") =>
  projectsRouter
    .createCaller({
      user: { id: artist, role: "artist" },
      req: {},
      res: {},
    } as any)
    .clientWorkspace({ clientId });
const glance = async (artist = "artist", clientId = "mia") =>
  (await card(artist, clientId)).glance!;

beforeEach(() => {
  m.related = { artist: ["mia", "noah"], "other-artist": ["mia"] };
  m.messageReads = [];
  m.messageLimits = [];
  world();
});

describe("At a glance on the client card", () => {
  it("is empty but present when there is nothing on record", async () => {
    expect(await glance()).toEqual({
      timeZone: "Australia/Perth",
      idea: null,
      stage: null,
      next: null,
      waiting: { unsignedForms: 0, openLink: null, moveAsked: null },
      lastContact: null,
    });
  });

  it("gives the idea from their request: style, size, placement and the first line, trimmed", async () => {
    const long =
      "  I would love a   fine-line fern that wraps around my forearm and keeps going up towards the elbow, with a small moth.\nSecond line";
    world({
      leads: [
        {
          id: 1,
          artistId: "artist",
          clientId: "mia",
          clientName: "Mia",
          clientEmail: "mia@example.com",
          status: "new",
          stylePreferences: JSON.stringify(["Fine line", "Botanical", "Dot"]),
          estimatedSize: "Medium",
          placement: "Forearm",
          projectDescription: long,
          createdAt: at(-30),
        },
      ],
    });
    const g = await glance();
    expect(g.idea).toMatchObject({
      style: "Fine line, Botanical",
      size: "Medium",
      placement: "Forearm",
    });
    expect(g.idea!.firstLine!.length).toBeLessThanOrEqual(90);
    expect(g.idea!.firstLine).toMatch(/^I would love a fine-line fern .*…$/);
    expect(g.stage).toEqual({ kind: "request", heldUntil: null });
  });

  it("takes the first line from their first message when no request says it", async () => {
    world({
      messages: [
        {
          id: 10,
          conversationId: 1,
          senderId: "mia",
          messageType: "text",
          content: "Hi! A small swallow on my wrist?",
          createdAt: at(-50),
        },
        {
          id: 11,
          conversationId: 1,
          senderId: "artist",
          messageType: "text",
          content: "Sounds lovely",
          createdAt: at(-49),
        },
      ],
    });
    const g = await glance();
    expect(g.idea).toEqual({
      style: null,
      size: null,
      placement: null,
      firstLine: "Hi! A small swallow on my wrist?",
    });
    expect(g.lastContact).toEqual({ from: "artist", at: isoAt(at(-49)) });
  });

  it("reads only this artist's records with this client", async () => {
    world({
      leads: [
        {
          id: 1,
          artistId: "other-artist",
          clientId: "mia",
          clientName: "Mia",
          clientEmail: "m@x",
          status: "new",
          placement: "Back",
          projectDescription: "For the other artist",
        },
        {
          id: 2,
          artistId: "artist",
          clientId: "noah",
          clientName: "Noah",
          clientEmail: "n@x",
          status: "new",
          placement: "Calf",
          projectDescription: "Noah's idea",
        },
      ],
      sessionPlans: [
        {
          id: 1,
          artistId: "other-artist",
          clientId: "mia",
          status: "pending",
          totalEstimateCents: 1,
          depositTotalCents: 1,
        },
      ],
      appointments: [sitting(1, { artistId: "other-artist" })],
      consent_forms: [
        { id: 1, artistId: "other-artist", clientId: "mia", status: "pending" },
      ],
      payment_requests: [
        {
          id: 1,
          appointmentId: 1,
          artistId: "other-artist",
          clientId: "mia",
          amountCents: 500,
          status: "pending",
          token: "t",
        },
      ],
      reschedule_requests: [
        {
          id: 1,
          appointmentId: 1,
          artistId: "other-artist",
          clientId: "mia",
          conversationId: 2,
          startsAt: at(72),
          endsAt: at(76),
          expiresAt: at(10),
          status: "pending",
          initiator: "client",
        },
      ],
      messages: [
        {
          id: 1,
          conversationId: 2,
          senderId: "mia",
          messageType: "text",
          content: "Only to the other artist",
          createdAt: at(-1),
        },
        {
          id: 2,
          conversationId: 3,
          senderId: "noah",
          messageType: "text",
          content: "Noah writing",
          createdAt: at(-1),
        },
      ],
    });
    const g = await glance();
    expect(g).toEqual({
      timeZone: "Australia/Perth",
      idea: null,
      stage: null,
      next: null,
      waiting: { unsignedForms: 0, openLink: null, moveAsked: null },
      lastContact: null,
    });
    // and the other artist sees their own, on their own clock
    const theirs = await glance("other-artist");
    expect(theirs.idea?.placement).toBe("Back");
    expect(theirs.timeZone).toBe("Pacific/Auckland");
    expect(theirs.next?.timeZone).toBe("Pacific/Auckland");
    expect(theirs.waiting.unsignedForms).toBe(1);
  });

  it("refuses a client who is not the artist's, before reading anything for the strip", async () => {
    await expect(card("artist", "stranger")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("gives only status facts when their details are held back, and never reads message words", async () => {
    m.related = { artist: [] };
    world({
      leads: [
        {
          id: 1,
          artistId: "artist",
          clientId: "mia",
          clientName: "Mia",
          clientEmail: "m@x",
          status: "new",
          placement: "Forearm",
          projectDescription: "Private words",
          createdAt: at(-5),
        },
      ],
      messages: [
        {
          id: 1,
          conversationId: 1,
          senderId: "mia",
          messageType: "text",
          content: "Private message words",
          createdAt: at(-2),
        },
      ],
    });
    const result = await card();
    expect(result.profileAvailable).toBe(false);
    expect(result.glance!.idea).toBeNull();
    expect(result.glance!.stage).toEqual({ kind: "request", heldUntil: null });
    expect(result.glance!.lastContact).toEqual({
      from: "client",
      at: isoAt(at(-2)),
    });
    expect(JSON.stringify(result.glance)).not.toMatch(/Private|Forearm/);
    expect(m.messageReads.flat()).not.toContain("content");
  });

  describe("where it stands", () => {
    const plan = (over: Record<string, unknown>) => ({
      id: 1,
      artistId: "artist",
      clientId: "mia",
      totalEstimateCents: 80000,
      depositTotalCents: 20000,
      source: "quote",
      createdAt: at(-24),
      ...over,
    });

    it("is Quoted, held until the quote's own hold", async () => {
      const hold = at(70);
      world({ sessionPlans: [plan({ status: "pending", expiresAt: hold })] });
      expect((await glance()).stage).toEqual({
        kind: "quoted",
        heldUntil: isoAt(hold),
      });
    });

    it("is Quoted with no date when the quote holds none", async () => {
      world({ sessionPlans: [plan({ status: "pending", expiresAt: null })] });
      expect((await glance()).stage).toEqual({
        kind: "quoted",
        heldUntil: null,
      });
    });

    it("is Quote lapsed when it lapsed, or its hold ran out before the job closed it", async () => {
      world({ sessionPlans: [plan({ status: "lapsed" })] });
      expect((await glance()).stage?.kind).toBe("lapsed");
      world({ sessionPlans: [plan({ status: "pending", expiresAt: at(-1) })] });
      expect((await glance()).stage?.kind).toBe("lapsed");
    });

    it("leaves out a book-now checkout that is still on hold", async () => {
      world({
        sessionPlans: [plan({ status: "pending", source: "booknow" })],
      });
      expect((await glance()).stage).toBeNull();
    });

    it("is Deposit paid while a balance is still to come, with the next sitting and what is owed", async () => {
      world({
        sessionPlans: [plan({ status: "accepted" })],
        appointments: [
          sitting(1, { sessionPlanId: 1 }),
          sitting(2, { startTime: at(400), sessionPlanId: 1 }),
        ],
      });
      const g = await glance();
      expect(g.stage).toEqual({ kind: "deposit", heldUntil: null });
      expect(g.next).toEqual({
        appointmentId: 1,
        startsAt: isoAt(at(48)),
        timeZone: "Australia/Perth",
        paidCents: 20000,
        remainingCents: 60000,
        confirmed: true,
      });
    });

    it("is Deposit paid for a paid quote whose sittings have no date ahead yet", async () => {
      world({
        sessionPlans: [plan({ status: "accepted", acceptedAt: at(-2) })],
      });
      expect((await glance()).stage?.kind).toBe("deposit");
    });

    it("is Booked when the next sitting is paid in full, or nothing was taken for it", async () => {
      world({
        appointments: [
          sitting(1, {
            totalPaidAmountCents: 80000,
            remainingBalanceCents: 0,
            paymentStatus: "fully_paid",
          }),
        ],
      });
      expect((await glance()).stage?.kind).toBe("booked");
      world({
        appointments: [
          sitting(1, { totalPaidAmountCents: 0, remainingBalanceCents: 80000 }),
        ],
      });
      const g = await glance();
      expect(g.stage?.kind).toBe("booked");
      expect(g.next?.remainingCents).toBe(80000);
    });

    it("keeps a sitting under way today as the next one until it ends", async () => {
      world({
        appointments: [sitting(1, { startTime: at(-2), endTime: at(3) })],
      });
      const g = await glance();
      expect(g.next?.appointmentId).toBe(1);
      expect(g.stage?.kind).toBe("deposit");
      world({
        appointments: [sitting(1, { startTime: at(-6), endTime: at(-1) })],
      });
      const after = await glance();
      expect(after.next).toBeNull();
      expect(after.stage).toEqual({ kind: "done", heldUntil: null });
    });

    const doneLead = {
      id: 1,
      artistId: "artist",
      clientId: "mia",
      clientName: "Mia",
      clientEmail: "m@x",
      status: "new",
    };

    it("says Sitting done for a confirmed sitting that ended without being marked finished", async () => {
      world({
        leads: [{ ...doneLead, createdAt: at(-500) }],
        appointments: [
          sitting(1, {
            status: "confirmed",
            startTime: at(-30),
            endTime: at(-26),
          }),
        ],
      });
      expect((await glance()).stage).toEqual({ kind: "done", heldUntil: null });
    });

    it("is Finished when a later sitting was marked finished after an earlier unmarked one", async () => {
      world({
        appointments: [
          sitting(1, {
            status: "confirmed",
            startTime: at(-64),
            endTime: at(-60),
          }),
          sitting(2, {
            status: "completed",
            startTime: at(-24),
            endTime: at(-20),
            completedAt: at(-20),
          }),
        ],
      });
      expect((await glance()).stage).toEqual({
        kind: "finished",
        heldUntil: null,
        // the finished one was never paid the rest
        owingCents: 60000,
      });
    });

    it("is Last sitting not marked finished when only an older sitting was marked, even if marked later", async () => {
      world({
        appointments: [
          sitting(1, {
            status: "completed",
            startTime: at(-340),
            endTime: at(-336),
            completedAt: at(-1),
          }),
          sitting(2, {
            status: "confirmed",
            startTime: at(-170),
            endTime: at(-166),
          }),
        ],
      });
      expect((await glance()).stage).toEqual({ kind: "done", heldUntil: null });
    });

    it("lets a later confirmed sitting win over an unmarked past one", async () => {
      world({
        appointments: [
          sitting(1, {
            status: "confirmed",
            startTime: at(-30),
            endTime: at(-26),
          }),
          sitting(2, {
            status: "confirmed",
            startTime: at(40),
            endTime: at(44),
          }),
        ],
      });
      const g = await glance();
      expect(g.next?.appointmentId).toBe(2);
      expect(["deposit", "booked"]).toContain(g.stage?.kind);
    });

    it("hides the line when a later no-show follows an unmarked sitting", async () => {
      world({
        appointments: [
          sitting(1, {
            status: "confirmed",
            startTime: at(-60),
            endTime: at(-56),
          }),
          sitting(2, {
            status: "no-show",
            startTime: at(-30),
            endTime: at(-26),
          }),
        ],
      });
      expect((await glance()).stage).toBeNull();
    });

    it("never counts a cancelled sitting as done", async () => {
      world({
        leads: [{ ...doneLead, createdAt: at(-500) }],
        appointments: [
          sitting(1, {
            status: "cancelled",
            startTime: at(-30),
            endTime: at(-26),
          }),
        ],
      });
      expect((await glance()).stage).toEqual({
        kind: "request",
        heldUntil: null,
      });
    });

    it("is a Request again when they ask for more after a sitting that was not marked finished", async () => {
      world({
        leads: [{ ...doneLead, createdAt: at(-2) }],
        appointments: [
          sitting(1, {
            status: "confirmed",
            startTime: at(-30),
            endTime: at(-26),
          }),
        ],
      });
      expect((await glance()).stage).toEqual({
        kind: "request",
        heldUntil: null,
      });
    });

    it("is Finished once the last sitting is done and nothing is ahead", async () => {
      world({
        sessionPlans: [plan({ status: "accepted", createdAt: at(-500) })],
        appointments: [
          sitting(1, {
            startTime: at(-30),
            status: "completed",
            completedAt: at(-24),
            sessionPlanId: 1,
            totalPaidAmountCents: 80000,
            remainingBalanceCents: 0,
            paymentStatus: "fully_paid",
          }),
          sitting(2, { startTime: at(40), status: "cancelled" }),
        ],
      });
      const g = await glance();
      expect(g.stage).toEqual({ kind: "finished", heldUntil: null });
      expect(g.next).toBeNull();
    });

    it("says what is still to pay on every finished sitting, to the cent", async () => {
      const done = {
        startTime: at(-30),
        endTime: at(-26),
        status: "completed",
      };
      world({
        appointments: [
          sitting(1, { ...done, completedAt: at(-24) }),
          sitting(2, {
            ...done,
            completedAt: at(-23),
            totalPaidAmountCents: 69950,
            remainingBalanceCents: 10050,
          }),
          // a cancelled sitting owes nothing
          sitting(3, { startTime: at(40), status: "cancelled" }),
        ],
      });
      expect((await glance()).stage).toEqual({
        kind: "finished",
        heldUntil: null,
        owingCents: 70050,
      });
    });

    it("is a Request again when they ask for new work after a finished piece", async () => {
      world({
        appointments: [
          sitting(1, {
            startTime: at(-300),
            status: "completed",
            completedAt: at(-290),
          }),
        ],
        leads: [
          {
            id: 1,
            artistId: "artist",
            clientId: "mia",
            clientName: "Mia",
            clientEmail: "m@x",
            status: "new",
            createdAt: at(-3),
          },
        ],
      });
      expect((await glance()).stage?.kind).toBe("request");
    });

    it("never calls a date still waiting to be confirmed Booked: it is the next sitting, not confirmed yet", async () => {
      const lead = {
        id: 1,
        artistId: "artist",
        clientId: "mia",
        clientName: "Mia",
        clientEmail: "m@x",
        status: "new",
        createdAt: at(-100),
      };
      world({
        leads: [lead],
        appointments: [
          sitting(1, {
            status: "pending",
            totalPaidAmountCents: 0,
            remainingBalanceCents: 80000,
          }),
        ],
      });
      let g = await glance();
      expect(g.stage).toEqual({ kind: "request", heldUntil: null });
      expect(g.next).toMatchObject({
        appointmentId: 1,
        confirmed: false,
        remainingCents: 80000,
      });
      // with a quote out for it, the quote is where it stands
      const hold = at(70);
      world({
        leads: [lead],
        sessionPlans: [plan({ status: "pending", expiresAt: hold })],
        appointments: [
          sitting(1, {
            status: "pending",
            sessionPlanId: 1,
            totalPaidAmountCents: 0,
            remainingBalanceCents: 80000,
          }),
        ],
      });
      g = await glance();
      expect(g.stage).toEqual({ kind: "quoted", heldUntil: isoAt(hold) });
      expect(g.next?.confirmed).toBe(false);
    });

    it("takes where it stands from the next confirmed sitting even when an unconfirmed date comes first", async () => {
      world({
        appointments: [
          sitting(1, { status: "pending", startTime: at(24), endTime: at(28) }),
          sitting(2, {
            startTime: at(200),
            endTime: at(204),
            totalPaidAmountCents: 80000,
            remainingBalanceCents: 0,
          }),
        ],
      });
      const g = await glance();
      expect(g.next).toMatchObject({ appointmentId: 1, confirmed: false });
      expect(g.stage?.kind).toBe("booked");
    });

    describe("a newer record that ended things is not called a fresh request", () => {
      const lead = {
        id: 1,
        artistId: "artist",
        clientId: "mia",
        clientName: "Mia",
        clientEmail: "m@x",
        status: "new",
        createdAt: at(-400),
      };
      it.each(["declined", "withdrawn", "refunded"])(
        "a quote %s after the request",
        async status => {
          world({
            leads: [lead],
            sessionPlans: [plan({ status, createdAt: at(-300) })],
          });
          expect((await glance()).stage).toBeNull();
        }
      );
      it("a no-show after the request", async () => {
        world({
          leads: [lead],
          appointments: [
            sitting(1, {
              status: "no-show",
              startTime: at(-200),
              endTime: at(-196),
            }),
          ],
        });
        expect((await glance()).stage).toBeNull();
      });
      it("an unpaid date whose time has passed", async () => {
        world({
          leads: [lead],
          appointments: [
            sitting(1, {
              status: "pending",
              startTime: at(-30),
              endTime: at(-26),
            }),
          ],
        });
        const g = await glance();
        expect(g.stage).toBeNull();
        expect(g.next).toBeNull();
      });
      it("but a request made after them is one", async () => {
        world({
          leads: [{ ...lead, createdAt: at(-5) }],
          sessionPlans: [plan({ status: "declined", createdAt: at(-300) })],
          appointments: [
            sitting(1, {
              status: "no-show",
              startTime: at(-200),
              endTime: at(-196),
            }),
          ],
        });
        expect((await glance()).stage).toEqual({
          kind: "request",
          heldUntil: null,
        });
      });
    });
  });

  describe("waiting on", () => {
    it("counts unsigned forms for sittings still on, gives the open link with its tracking, and a move they asked for", async () => {
      world({
        appointments: [
          sitting(1),
          sitting(2, { startTime: at(-200), status: "cancelled" }),
        ],
        consent_forms: [
          {
            id: 1,
            artistId: "artist",
            clientId: "mia",
            appointmentId: 1,
            status: "pending",
            title: "Consent",
            formType: "procedure_consent",
          },
          {
            id: 2,
            artistId: "artist",
            clientId: "mia",
            appointmentId: 1,
            status: "pending",
            title: "Medical",
            formType: "medical_release",
          },
          {
            id: 3,
            artistId: "artist",
            clientId: "mia",
            appointmentId: 1,
            status: "signed",
            title: "Done",
            formType: "form_9",
          },
          {
            id: 4,
            artistId: "artist",
            clientId: "mia",
            appointmentId: 2,
            status: "pending",
            title: "Old",
            formType: "form_9",
          },
        ],
        payment_requests: [
          {
            id: 1,
            appointmentId: 1,
            artistId: "artist",
            clientId: "mia",
            amountCents: 30000,
            status: "pending",
            token: "old",
            expiresAt: at(-1),
          },
          {
            id: 2,
            appointmentId: 1,
            artistId: "artist",
            clientId: "mia",
            amountCents: 60000,
            status: "pending",
            token: "new",
            createdAt: at(-6),
            lastSentAt: at(-3),
            seenAt: at(-2),
            expiresAt: at(40),
          },
          {
            id: 3,
            appointmentId: 1,
            artistId: "artist",
            clientId: "mia",
            amountCents: 100,
            status: "paid",
            token: "paid",
          },
        ],
        reschedule_requests: [
          {
            id: 1,
            appointmentId: 1,
            artistId: "artist",
            clientId: "mia",
            conversationId: 1,
            startsAt: at(100),
            endsAt: at(104),
            expiresAt: at(20),
            status: "pending",
            initiator: "artist",
          },
          {
            id: 2,
            appointmentId: 1,
            artistId: "artist",
            clientId: "mia",
            conversationId: 1,
            startsAt: at(120),
            endsAt: at(124),
            expiresAt: at(20),
            status: "pending",
            initiator: "client",
          },
        ],
      });
      expect((await glance()).waiting).toEqual({
        unsignedForms: 2,
        openLink: {
          amountCents: 60000,
          sentAt: isoAt(at(-3)),
          seenAt: isoAt(at(-2)),
        },
        moveAsked: { appointmentId: 1, startsAt: isoAt(at(120)) },
      });
    });

    it("leaves out a move ask that ran out", async () => {
      world({
        appointments: [sitting(1)],
        reschedule_requests: [
          {
            id: 2,
            appointmentId: 1,
            artistId: "artist",
            clientId: "mia",
            conversationId: 1,
            startsAt: at(120),
            endsAt: at(124),
            expiresAt: at(-1),
            status: "pending",
            initiator: "client",
          },
        ],
      });
      expect((await glance()).waiting.moveAsked).toBeNull();
    });
  });

  it("says who wrote last, leaving system lines out", async () => {
    world({
      messages: [
        {
          id: 1,
          conversationId: 1,
          senderId: "artist",
          messageType: "text",
          content: "a",
          createdAt: at(-60),
        },
        {
          id: 2,
          conversationId: 1,
          senderId: "mia",
          messageType: "image",
          content: "b",
          createdAt: at(-48),
        },
        {
          id: 3,
          conversationId: 1,
          senderId: "artist",
          messageType: "system",
          content: "Deposit received",
          createdAt: at(-1),
        },
      ],
    });
    expect((await glance()).lastContact).toEqual({
      from: "client",
      at: isoAt(at(-48)),
    });
  });

  it("reads the thread one row at a time: the newest either wrote, and their first text", async () => {
    const row = (
      id: number,
      senderId: string,
      createdAt: string,
      messageType = "text",
      content = `m${id}`
    ) => ({ id, conversationId: 1, senderId, messageType, content, createdAt });
    world({
      // stored out of order, and with a tie on the second
      messages: [
        row(5, "artist", at(-3)),
        row(2, "mia", at(-90), "text", "Second thing"),
        row(1, "mia", at(-90), "text", "  First thing I wrote\nmore"),
        row(9, "mia", at(-3), "image"),
        row(4, "artist", at(-1), "system"),
        row(7, "someone-else", at(-0.5)),
        ...Array.from({ length: 40 }, (_, i) =>
          row(100 + i, "artist", at(-200))
        ),
      ],
    });
    const g = await glance();
    expect(g.lastContact).toEqual({ from: "client", at: isoAt(at(-3)) });
    expect(g.idea?.firstLine).toBe("First thing I wrote");
    // two reads, each of a single row
    expect(m.messageLimits).toEqual([1, 1]);
  });

  it("does not read their first text at all when their details are held back", async () => {
    m.related = { artist: [] };
    world({
      messages: [
        {
          id: 1,
          conversationId: 1,
          senderId: "mia",
          messageType: "text",
          content: "Private",
          createdAt: at(-2),
        },
      ],
    });
    await glance();
    expect(m.messageLimits).toEqual([1]);
  });

  it("keeps a long size and placement to a short line each", async () => {
    world({
      leads: [
        {
          id: 1,
          artistId: "artist",
          clientId: "mia",
          clientName: "Mia",
          clientEmail: "m@x",
          status: "new",
          estimatedSize: "Large (palm-sized or bigger, roughly 15cm by 20cm)",
          placement: "Left forearm, inner side wrapping to the elbow",
          createdAt: at(-1),
        },
      ],
    });
    const { idea } = await glance();
    for (const fact of [idea!.size!, idea!.placement!]) {
      expect(Array.from(fact).length).toBeLessThanOrEqual(40);
      expect(fact.endsWith("…")).toBe(true);
    }
    expect(idea!.placement).toMatch(/^Left forearm, inner side/);
  });

  it("keeps the card's existing fields as they were", async () => {
    world({ appointments: [sitting(1)] });
    const result = await card();
    expect(Object.keys(result.sessions[0]).sort()).toEqual(
      [
        "id",
        "title",
        "projectName",
        "startTime",
        "endTime",
        "timeZone",
        "status",
        "conversationId",
        "paidCents",
      ].sort()
    );
  });
});

describe("the strip's words", () => {
  it("cuts a long first line at a word, with an ellipsis", () => {
    expect(firstLineOf("\n\n  Short one  \nnext")).toBe("Short one");
    const cut = firstLineOf("word ".repeat(40))!;
    expect(cut.endsWith("…")).toBe(true);
    expect(Array.from(cut).length).toBeLessThanOrEqual(90);
    expect(firstLineOf("   ")).toBeNull();
  });
  it("reads styles stored as JSON or as plain words", () => {
    expect(stylesOf('["Realism","Colour","Script"]')).toBe("Realism, Colour");
    expect(stylesOf("Blackwork")).toBe("Blackwork");
    expect(stylesOf("[]")).toBeNull();
    expect(stylesOf(null)).toBeNull();
  });
});
