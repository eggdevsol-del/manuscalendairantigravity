// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as s from "../../drizzle/schema";

const dialect = new MySqlDialect();
const m = vi.hoisted(() => ({
  plans: [] as any[],
  applications: [] as any[],
  forms: [] as any[],
  formQueries: [] as { sql: string; params: unknown[] }[],
  offers: false,
  tx: null as any,
  retrieve: vi.fn(),
  cancel: vi.fn(),
  createIntent: vi.fn(),
}));

/** The rows a where clause asks for: the id compared first. */
const firstParam = (where: any) => dialect.sqlToQuery(where).params[0];

const policy = vi.hoisted(() => ({ row: undefined as any, log: vi.fn() }));
vi.mock("../services/policyService", () => ({
  getPolicyByType: async () => policy.row,
}));
vi.mock("../services/systemLogService", () => ({
  sysLogger: { info: policy.log },
  createLog: async () => {},
}));
vi.mock("../db", () => ({
  getDb: async () => ({
    query: {
      sessionPlans: {
        findFirst: async ({ where }: any) =>
          m.plans.find(p => p.id === firstParam(where)) ?? null,
        findMany: async ({ where }: any) => {
          const { params } = dialect.sqlToQuery(where);
          if (params.length === 1)
            return m.plans.filter(
              p => p.conversationId === params[0] || p.clientId === params[0]
            );
          return m.plans.filter(
            p => p.artistId === params[0] && p.clientId === params[1]
          );
        },
      },
      offerApplications: {
        findFirst: async ({ where }: any) =>
          m.applications.find(a => a.planId === firstParam(where)) ?? null,
      },
    },
    select: () => ({
      from: (table: unknown) => {
        const read = async (where: any, joined: unknown) => {
          if (table !== s.consentForms) return []; // no deposit recorded on a sitting
          expect(joined).toBe(s.appointments);
          const { sql, params } = dialect.sqlToQuery(where);
          m.formQueries.push({ sql, params });
          // clientId, form status, the sittings, the open sitting states, then "now"
          const [clientId, status, ...rest] = params;
          const ids = rest.filter(p => typeof p === "number");
          const open = rest.slice(ids.length, -1);
          const now = rest[rest.length - 1] as string;
          return m.forms
            .filter(
              f =>
                f.clientId === clientId &&
                f.status === status &&
                ids.includes(f.appointmentId) &&
                open.includes(f.sittingStatus ?? "confirmed") &&
                (f.startTime ?? "2100-01-01 00:00:00") > now
            )
            .map(f => ({
              appointmentId: f.appointmentId,
              startTime: f.startTime ?? "2100-01-01 00:00:00",
            }));
        };
        return {
          where: (where: any) => read(where, null),
          innerJoin: (joined: unknown) => ({
            where: (where: any) => read(where, joined),
          }),
        };
      },
    }),
  }),
}));
vi.mock("../services/stripe", () => ({
  stripe: {
    paymentIntents: {
      retrieve: m.retrieve,
      cancel: m.cancel,
      update: vi.fn(),
    },
  },
}));
vi.mock("../services/offerAvailability", () => ({
  offersEnabled: () => m.offers,
}));
vi.mock("../services/core", async original => ({
  ...(await original<typeof import("../services/core")>()),
  withDatabaseTransaction: async (work: (tx: unknown) => unknown) => work(m.tx),
}));
vi.mock("../services/paymentIntents", () => ({
  createDepositPaymentIntent: m.createIntent,
}));
vi.mock("../services/access", async original => ({
  ...(await original<typeof import("../services/access")>()),
  requireConversationAccess: async () => ({}),
}));
vi.mock("../services/artistPaymentReadiness", () => ({
  artistCanAcceptPayments: async () => true,
}));
import {
  sessionPlansRouter,
  CARD_CHECK_MESSAGE,
  LAPSED_MESSAGE,
  withDeadline,
} from "./sessionPlans";

const STAMP = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const inHours = (h: number) => STAMP(new Date(Date.now() + h * 3600000));
const PROCESSING =
  "This payment is already processing. Check Bookings for confirmation; do not pay again.";

const caller = (id: string) =>
  sessionPlansRouter.createCaller({ user: { id, role: "user" } } as any);
const item = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  sessionPlanId: 5,
  sessionIndex: id,
  startsAt: `2100-03-0${id} 01:00:00`,
  durationMinutes: 180,
  estimateCents: 100000,
  depositCents: 25000,
  appointmentId: null,
  ...over,
});
const plan = (over: Record<string, unknown> = {}) => ({
  id: 5,
  artistId: "artist",
  clientId: "client",
  conversationId: 7,
  status: "pending",
  stripeSessionId: null,
  depositTotalCents: 50000,
  totalEstimateCents: 200000,
  platformFeeCents: 1700,
  expiresAt: null,
  nudgedAt: null,
  lapsedAt: null,
  message: null,
  items: [item(1), item(2)],
  ...over,
});

beforeEach(() => {
  m.plans = [];
  m.applications = [];
  m.forms = [];
  m.formQueries = [];
  m.offers = false;
  m.retrieve.mockReset();
  m.cancel.mockReset();
  m.createIntent.mockReset();
});

describe("sessionPlans.getById extras", () => {
  it("counts only this client's unsigned forms for this quote's own sittings", async () => {
    m.plans = [
      plan({
        status: "accepted",
        items: [
          item(1, { appointmentId: 101 }),
          item(2, { appointmentId: 102 }),
        ],
      }),
    ];
    m.forms = [
      { appointmentId: 102, clientId: "client", status: "pending" },
      { appointmentId: 102, clientId: "client", status: "pending" },
      { appointmentId: 101, clientId: "client", status: "signed" },
      // another sitting of the same client, outside this quote
      { appointmentId: 300, clientId: "client", status: "pending" },
      // someone else's form on one of these sittings
      { appointmentId: 101, clientId: "other", status: "pending" },
    ];
    const result = await caller("client").getById({ sessionPlanId: 5 });
    expect(result.unsignedFormCount).toBe(2);
    expect(result.unsignedFormAppointmentId).toBe(102);
    expect(m.formQueries[0].params.slice(0, 6)).toEqual([
      "client",
      "pending",
      101,
      102,
      "pending",
      "confirmed",
    ]);
    // the artist of the plan reads the same count
    await expect(
      caller("artist").getById({ sessionPlanId: 5 })
    ).resolves.toMatchObject({ unsignedFormCount: 2 });
  });

  it("leaves out forms on sittings that were cancelled, are over or have started, and picks the next sitting by time", async () => {
    m.plans = [
      plan({
        status: "accepted",
        items: [
          item(1, { appointmentId: 101 }),
          item(2, { appointmentId: 102 }),
          item(3, { appointmentId: 103 }),
          item(4, { appointmentId: 104 }),
          item(5, { appointmentId: 105 }),
        ],
      }),
    ];
    m.forms = [
      // sitting 1 was cancelled by the artist; its form was never signed
      {
        appointmentId: 101,
        clientId: "client",
        status: "pending",
        sittingStatus: "cancelled",
      },
      // sitting 2 already took place (a paper form)
      {
        appointmentId: 102,
        clientId: "client",
        status: "pending",
        sittingStatus: "confirmed",
        startTime: "2020-01-01 01:00:00",
      },
      {
        appointmentId: 103,
        clientId: "client",
        status: "pending",
        sittingStatus: "completed",
      },
      // sitting 5 was moved before sitting 4: it is the next one to sign for
      {
        appointmentId: 104,
        clientId: "client",
        status: "pending",
        sittingStatus: "confirmed",
        startTime: "2100-06-01 01:00:00",
      },
      {
        appointmentId: 105,
        clientId: "client",
        status: "pending",
        sittingStatus: "pending",
        startTime: "2100-05-01 01:00:00",
      },
    ];
    const before = Date.now();
    const result = await caller("client").getById({ sessionPlanId: 5 });
    expect(result.unsignedFormCount).toBe(2);
    expect(result.unsignedFormAppointmentId).toBe(105);
    // "now" is the database's UTC stamp of this read
    const now = m.formQueries[0].params.at(-1) as string;
    expect(now).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    expect(+new Date(`${now.replace(" ", "T")}Z`)).toBeGreaterThanOrEqual(
      Math.floor(before / 1000) * 1000
    );
    // read through the sitting (the mock checks the join is on appointments)
    expect(m.formQueries[0].sql).toContain(
      "`appointments`.`status` in (?, ?) and `appointments`.`startTime` > ?"
    );
  });

  it("has nothing to sign once every sitting is cancelled", async () => {
    m.plans = [
      plan({
        status: "accepted",
        items: [
          item(1, { appointmentId: 101 }),
          item(2, { appointmentId: 102 }),
        ],
      }),
    ];
    m.forms = [101, 102].map(appointmentId => ({
      appointmentId,
      clientId: "client",
      status: "pending",
      sittingStatus: "cancelled",
    }));
    const result = await caller("client").getById({ sessionPlanId: 5 });
    expect(result.unsignedFormCount).toBe(0);
    expect(result.unsignedFormAppointmentId).toBeNull();
  });

  it("has no forms before the deposit books the sittings, and asks nothing", async () => {
    m.plans = [plan()];
    m.forms = [{ appointmentId: 101, clientId: "client", status: "pending" }];
    const result = await caller("client").getById({ sessionPlanId: 5 });
    expect(result.unsignedFormCount).toBe(0);
    expect(result.unsignedFormAppointmentId).toBeNull();
    expect(m.formQueries).toEqual([]);
  });

  it("gives the deposit before the voucher from the snapshot, whole and per sitting", async () => {
    m.offers = true;
    m.plans = [
      plan({
        depositTotalCents: 0,
        items: [item(1, { depositCents: 0 }), item(2, { depositCents: 0 })],
      }),
    ];
    m.applications = [
      {
        planId: 5,
        offerId: 3,
        status: "reserved",
        quoteJson: JSON.stringify({
          original: 200000,
          discountCents: 0,
          creditCents: 60000,
        }),
        originalJson: JSON.stringify({
          id: 5,
          depositTotalCents: 50000,
          items: [
            { id: 1, depositCents: 25000 },
            { id: 2, depositCents: 25000 },
          ],
        }),
      },
    ];
    const result = await caller("client").getById({ sessionPlanId: 5 });
    expect(result.offerSummary).toEqual({
      offerId: 3,
      originalTotalEstimateCents: 200000,
      discountCents: 0,
      creditCents: 60000,
      originalDepositTotalCents: 50000,
      items: [
        { id: 1, originalDepositCents: 25000, depositCents: 0 },
        { id: 2, originalDepositCents: 25000, depositCents: 0 },
      ],
    });
  });

  it("leaves out what a very old snapshot does not have", async () => {
    m.offers = true;
    m.plans = [plan()];
    m.applications = [
      {
        planId: 5,
        offerId: 3,
        status: "redeemed",
        quoteJson: JSON.stringify({ original: 200000, creditCents: 100 }),
        originalJson: JSON.stringify({ items: [{ id: 2 }] }),
      },
    ];
    const result = await caller("client").getById({ sessionPlanId: 5 });
    expect(result.offerSummary).toMatchObject({
      originalDepositTotalCents: null,
      items: [
        { id: 1, originalDepositCents: null, depositCents: 25000 },
        { id: 2, originalDepositCents: null, depositCents: 25000 },
      ],
    });
  });

  it("returns the deadline as ISO and says when the hold has run out", async () => {
    m.plans = [plan({ expiresAt: "2020-01-01 10:00:00" })];
    await expect(
      caller("client").getById({ sessionPlanId: 5 })
    ).resolves.toMatchObject({
      expiresAt: "2020-01-01T10:00:00.000Z",
      lapsed: true,
    });
    m.plans = [plan({ expiresAt: "2100-01-01 10:00:00" })];
    await expect(
      caller("client").getById({ sessionPlanId: 5 })
    ).resolves.toMatchObject({
      expiresAt: "2100-01-01T10:00:00.000Z",
      lapsed: false,
    });
    // no hold: never lapses (today's behaviour)
    m.plans = [plan()];
    await expect(
      caller("client").getById({ sessionPlanId: 5 })
    ).resolves.toMatchObject({ expiresAt: null, lapsed: false });
    m.plans = [plan({ status: "lapsed", expiresAt: "2020-01-01 10:00:00" })];
    await expect(
      caller("client").getById({ sessionPlanId: 5 })
    ).resolves.toMatchObject({ lapsed: true });
  });

  it("never calls a quote lapsed while its payment is going through", async () => {
    m.plans = [
      plan({ expiresAt: "2020-01-01 10:00:00", stripeSessionId: "pi_late" }),
    ];
    m.retrieve.mockResolvedValue({ id: "pi_late", status: "processing" });
    await expect(
      caller("client").getById({ sessionPlanId: 5 })
    ).resolves.toMatchObject({ paymentState: "processing", lapsed: false });
  });

  it("is still FORBIDDEN to anyone but the plan's artist and client", async () => {
    m.plans = [plan()];
    await expect(
      caller("stranger").getById({ sessionPlanId: 5 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.formQueries).toEqual([]);
  });

  it("getByConversation and getByClient carry the deadline too", async () => {
    m.plans = [plan({ expiresAt: "2020-01-01 10:00:00" })];
    const byClient = await caller("client").getByClient();
    expect(byClient[0]).toMatchObject({
      expiresAt: "2020-01-01T10:00:00.000Z",
      lapsed: true,
    });
    const byConversation = await caller("client").getByConversation({
      conversationId: 7,
    });
    expect(byConversation[0]).toMatchObject({
      expiresAt: "2020-01-01T10:00:00.000Z",
      lapsed: true,
    });
  });

  it("getByConversation never calls a quote with a checkout lapsed: it does not ask Stripe", async () => {
    // the client paid at 47:59 and the webhook is late, or a bank debit is still processing
    m.plans = [
      plan({ expiresAt: "2020-01-01 10:00:00", stripeSessionId: "pi_late" }),
    ];
    const byConversation = await caller("client").getByConversation({
      conversationId: 7,
    });
    expect(byConversation[0]).toMatchObject({
      expiresAt: "2020-01-01T10:00:00.000Z",
      lapsed: false,
      stripeSessionId: "pi_late",
    });
    expect(byConversation[0]).not.toHaveProperty("paymentState");
    expect(m.retrieve).not.toHaveBeenCalled();
    // once the lapse run (which checks the payment) closed it, it reads lapsed
    m.plans = [plan({ status: "lapsed", stripeSessionId: "pi_late" })];
    const closed = await caller("client").getByConversation({
      conversationId: 7,
    });
    expect(closed[0]).toMatchObject({ lapsed: true });
  });
});

describe("withDeadline", () => {
  const now = new Date("2026-12-19T00:00:00Z");
  it("reads a pending quote past its hold as lapsed, a recorded deposit never", () => {
    const base = { status: "pending", expiresAt: "2026-12-18 23:59:59" };
    expect(withDeadline(base, now).lapsed).toBe(true);
    expect(withDeadline({ ...base, depositRecorded: true }, now).lapsed).toBe(
      false
    );
    expect(
      withDeadline({ ...base, expiresAt: "2026-12-19 00:00:01" }, now).lapsed
    ).toBe(false);
    expect(
      withDeadline({ status: "accepted", expiresAt: base.expiresAt }, now)
    ).toMatchObject({ lapsed: false });
    expect(withDeadline({ status: "pending", expiresAt: null }, now)).toEqual({
      status: "pending",
      expiresAt: null,
      lapsed: false,
    });
  });
});

/** The transaction accept runs in: plan and artist locks recorded, every write recorded. */
function acceptWorld(row: Record<string, unknown>) {
  const locks: string[] = [];
  const updates: unknown[] = [];
  const stored = plan(row);
  m.tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          for: async () => {
            locks.push(table === s.sessionPlans ? "plan" : "artist");
            return table === s.sessionPlans ? [stored] : [{ id: "artist" }];
          },
        }),
      }),
    }),
    query: {
      sessionPlans: { findFirst: async () => stored },
    },
    update: () => ({
      set: (values: unknown) => ({
        where: async () => {
          updates.push(values);
          return [{ affectedRows: 1 }];
        },
      }),
    }),
    insert: () => ({
      values: async () => {
        throw new Error("nothing is written for a lapsed quote");
      },
    }),
  };
  return { locks, updates };
}

describe("a quote's deposit and the cancellation policy", () => {
  it("sends the artist's policy with the quote", async () => {
    policy.row = { content: "A week's notice, please.", enabled: 1 };
    m.plans = [plan({})];
    const result = await caller("client").getById({ sessionPlanId: 5 });
    policy.row = undefined;
    expect(result.cancellationPolicy).toEqual({
      text: "A week's notice, please.",
      custom: true,
    });
  });

  it("makes no checkout under words the artist has since changed", async () => {
    policy.row = { content: "A week's notice, please.", enabled: 1 };
    const w = acceptWorld({ expiresAt: inHours(5) });
    await expect(
      caller("client").accept({
        sessionPlanId: 5,
        policyShown: "Deposits are non-refundable.",
      })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("policy has just changed"),
    });
    policy.row = undefined;
    expect(m.createIntent).not.toHaveBeenCalled();
    expect(w.updates).toEqual([]);
    expect(policy.log).not.toHaveBeenCalled();
  });
});

describe("sessionPlans.accept after the hold ran out", () => {
  it("refuses calmly and makes no checkout when none was started", async () => {
    const w = acceptWorld({ expiresAt: inHours(-1) });
    for (let i = 0; i < 2; i++)
      await expect(
        caller("client").accept({ sessionPlanId: 5 })
      ).rejects.toMatchObject({ code: "CONFLICT", message: LAPSED_MESSAGE });
    expect(m.retrieve).not.toHaveBeenCalled();
    expect(m.createIntent).not.toHaveBeenCalled();
    expect(w.updates).toEqual([]);
    // decided under the plan lock, then the artist's
    expect(w.locks.slice(0, 2)).toEqual(["plan", "artist"]);
  });

  it.each(["processing", "succeeded", "requires_capture"])(
    "tells a client whose own payment is %s not to pay again, never that it lapsed",
    async status => {
      const w = acceptWorld({
        expiresAt: inHours(-1),
        stripeSessionId: "pi_own",
      });
      m.retrieve.mockResolvedValue({ id: "pi_own", status });
      await expect(
        caller("client").accept({ sessionPlanId: 5 })
      ).rejects.toMatchObject({ code: "CONFLICT", message: PROCESSING });
      expect(m.createIntent).not.toHaveBeenCalled();
      expect(m.cancel).not.toHaveBeenCalled();
      expect(w.updates).toEqual([]);
    }
  );

  it("tells a client still in their bank's card check to finish it, never that it lapsed or nothing was charged", async () => {
    const w = acceptWorld({
      expiresAt: inHours(-1),
      stripeSessionId: "pi_own",
    });
    m.retrieve.mockResolvedValue({
      id: "pi_own",
      status: "requires_action",
      client_secret: "secret",
    });
    for (let i = 0; i < 2; i++)
      await expect(
        caller("client").accept({ sessionPlanId: 5 })
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: CARD_CHECK_MESSAGE,
      });
    expect(CARD_CHECK_MESSAGE).not.toMatch(/lapsed|nothing was charged/i);
    expect(m.createIntent).not.toHaveBeenCalled();
    expect(m.cancel).not.toHaveBeenCalled();
    expect(w.updates).toEqual([]);
    expect(w.locks.slice(0, 2)).toEqual(["plan", "artist"]);
  });

  it.each(["requires_payment_method", "requires_confirmation", "canceled"])(
    "refuses a checkout left open (%s) as lapsed, and reuses nothing",
    async status => {
      const w = acceptWorld({
        expiresAt: inHours(-1),
        stripeSessionId: "pi_own",
      });
      m.retrieve.mockResolvedValue({
        id: "pi_own",
        status,
        client_secret: "secret",
      });
      await expect(
        caller("client").accept({ sessionPlanId: 5 })
      ).rejects.toMatchObject({ code: "CONFLICT", message: LAPSED_MESSAGE });
      expect(m.createIntent).not.toHaveBeenCalled();
      // the lapse run closes the checkout; accept only refuses
      expect(m.cancel).not.toHaveBeenCalled();
      expect(w.updates).toEqual([]);
    }
  );

  it("passes over a checkout Stripe no longer has, and asks again later when Stripe cannot answer", async () => {
    acceptWorld({ expiresAt: inHours(-1), stripeSessionId: "pi_gone" });
    m.retrieve.mockRejectedValueOnce({ code: "resource_missing" });
    await expect(
      caller("client").accept({ sessionPlanId: 5 })
    ).rejects.toMatchObject({ code: "CONFLICT", message: LAPSED_MESSAGE });
    m.retrieve.mockRejectedValueOnce(new Error("Stripe is down"));
    await expect(
      caller("client").accept({ sessionPlanId: 5 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "We could not check this payment just now. Try again in a minute.",
    });
    expect(m.createIntent).not.toHaveBeenCalled();
  });

  it("a quote the lapse run already closed is refused without asking Stripe", async () => {
    acceptWorld({ status: "lapsed", stripeSessionId: "pi_closed" });
    await expect(
      caller("client").accept({ sessionPlanId: 5 })
    ).rejects.toMatchObject({ code: "CONFLICT", message: LAPSED_MESSAGE });
    expect(m.retrieve).not.toHaveBeenCalled();
  });

  it("a stranger is FORBIDDEN before any deadline is looked at", async () => {
    acceptWorld({ expiresAt: inHours(-1), stripeSessionId: "pi_own" });
    await expect(
      caller("stranger").accept({ sessionPlanId: 5 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.retrieve).not.toHaveBeenCalled();
  });
});
