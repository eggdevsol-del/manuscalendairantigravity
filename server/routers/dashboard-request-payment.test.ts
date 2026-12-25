// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const m = vi.hoisted(() => ({
  db: vi.fn(),
  log: vi.fn(),
  appointment: {} as any,
  requests: [] as any[],
  writes: [] as { table: unknown; value: any }[],
  token: vi.fn((id: number) => `token-${id}`),
  offers: false,
  /** True when the client and the artist have blocked each other (user_blocks). */
  blocked: false,
  activeOffer: null as null | { requestId: number | null },
  cancelOffer: vi.fn(async (..._args: unknown[]) => {}),
  stripe: {
    checkout: { sessions: { retrieve: vi.fn(), expire: vi.fn() } },
    paymentIntents: { retrieve: vi.fn(), cancel: vi.fn() },
  },
}));
vi.mock("../services/core", () => ({
  getDb: m.db,
  withDatabaseTransaction: async (fn: any) => fn(await m.db()),
}));
vi.mock("../db", () => ({ getDb: m.db }));
vi.mock("../services/stripe", () => ({ stripe: m.stripe }));
vi.mock("../services/offerAvailability", () => ({
  offersEnabled: () => m.offers,
}));
vi.mock("../services/offerBalance", () => ({
  cancelOfferBalance: (...args: unknown[]) => m.cancelOffer(...args),
}));
vi.mock("../services/appointmentService", () => ({
  createProcedureLog: m.log,
}));
vi.mock("../services/paymentRequestToken", () => ({
  createPaymentRequestToken: (id: number) => m.token(id),
}));
import { dashboardRouter } from "./dashboard";
import * as schema from "../../drizzle/schema";

const dialect = new MySqlDialect();
const caller = () =>
  dashboardRouter.createCaller({
    user: { id: "artist", role: "artist", name: "Artist" },
    req: {},
    res: {},
  } as any);
/** A time as payment_requests.expiresAt stores it, `hours` from now. */
const stored = (hours: number) =>
  new Date(Date.now() + hours * 3600_000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");

beforeEach(() => {
  vi.clearAllMocks();
  m.token.mockImplementation((id: number) => `token-${id}`);
  m.offers = false;
  m.blocked = false;
  m.activeOffer = null;
  m.cancelOffer.mockImplementation(async () => {});
  m.writes = [];
  m.requests = [];
  m.appointment = {
    id: 1,
    artistId: "artist",
    clientId: "client",
    status: "confirmed",
    startTime: "2026-01-01 09:00:00",
    totalExpectedAmountCents: 200000,
    totalPaidAmountCents: 50000,
    remainingBalanceCents: 150000,
  };
  m.stripe.checkout.sessions.expire.mockResolvedValue({ status: "expired" });
  // One sitting's rows. Locked reads are answered as MySQL would answer the rendered query.
  const db: any = {
    select: () => ({
      from: (table: unknown) => ({
        where: (condition: any) => ({
          limit: async () =>
            table === schema.userBlocks && m.blocked
              ? [{ blockerId: "client" }]
              : [],
          for: async () => {
            if (table === schema.appointments) return [m.appointment];
            const { params } = dialect.sqlToQuery(condition);
            const at = params.find(
              p => typeof p === "string" && /^\d{4}-\d\d-\d\d /.test(p)
            ) as string;
            return m.requests.filter(
              r => r.status === "pending" && r.expiresAt <= at
            );
          },
        }),
      }),
    }),
    query: {
      paymentRequests: {
        findFirst: async () => m.requests.find(r => r.status === "pending"),
      },
      aftercareTemplates: { findFirst: async () => ({ id: 3 }) },
    },
    update: (table: unknown) => ({
      set: (value: any) => ({
        where: async (condition: any) => {
          m.writes.push({ table, value });
          if (table !== schema.paymentRequests) return;
          const { params } = dialect.sqlToQuery(condition);
          for (const r of m.requests)
            if (
              params.includes(r.id) &&
              (!params.includes("pending") || r.status === "pending")
            )
              Object.assign(r, value);
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: async (value: any) => {
        m.writes.push({ table, value });
        return [{ insertId: 42 }];
      },
    }),
  };
  m.db.mockResolvedValue(db);
});

const lapsed = () => ({
  id: 5,
  appointmentId: 1,
  status: "pending",
  token: "old-token",
  amountCents: 150000,
  stripeCheckoutSessionId: "cs_old",
  expiresAt: stored(-1),
});
const inserted = () =>
  m.writes.filter(
    w => w.table === schema.paymentRequests && "amountCents" in w.value
  );

describe("requestPayment with a link past its 48 hours", () => {
  it("closes the lapsed link and sends a new one", async () => {
    m.requests = [lapsed()];
    m.stripe.checkout.sessions.retrieve.mockResolvedValue({
      status: "open",
      payment_status: "unpaid",
    });
    const result = await caller().requestPayment({
      appointmentId: 1,
      amountCents: 150000,
    });
    expect(m.stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_old");
    expect(m.requests[0].status).toBe("expired");
    expect(result).toMatchObject({ requestId: 42, token: "token-42" });
    expect(inserted()).toHaveLength(1);
    expect(
      m.writes.find(w => w.table === schema.notificationOutbox)
    ).toBeDefined();
  });

  it("finishing the sitting makes a new link and never returns the lapsed one", async () => {
    m.requests = [lapsed()];
    m.stripe.checkout.sessions.retrieve.mockResolvedValue({
      status: "expired",
    });
    const result = await caller().requestPayment({
      appointmentId: 1,
      amountCents: 100,
      completeSession: true,
    });
    expect(result.token).toBe("token-42");
    expect(result.paymentUrl).not.toContain("old-token");
    expect(inserted()[0].value.amountCents).toBe(150000);
    expect(m.requests[0].status).toBe("expired");
    expect(m.log).toHaveBeenCalledWith(1);
  });

  it("refuses calmly, changing nothing, while a payment on the lapsed link completes", async () => {
    m.requests = [lapsed()];
    m.stripe.checkout.sessions.retrieve.mockResolvedValue({
      status: "complete",
      payment_status: "paid",
    });
    const refusal = await caller()
      .requestPayment({ appointmentId: 1, amountCents: 150000 })
      .catch(e => e);
    expect(refusal).toMatchObject({ code: "CONFLICT" });
    expect(refusal.message).toMatch(/going through/);
    // no link is made or sent
    expect(
      m.writes.filter(
        w =>
          w.table === schema.paymentRequests ||
          w.table === schema.notificationOutbox
      )
    ).toEqual([]);
    expect(m.requests[0].status).toBe("pending");
  });

  it("still finishes the sitting while a payment on the lapsed link completes, sending no link", async () => {
    m.requests = [lapsed()];
    m.stripe.checkout.sessions.retrieve.mockResolvedValue({
      status: "complete",
      payment_status: "paid",
    });
    const result = await caller().requestPayment({
      appointmentId: 1,
      amountCents: 100,
      completeSession: true,
    });
    expect(result).toMatchObject({
      success: true,
      requestId: null,
      token: null,
      paymentUrl: null,
      linkRefusal: expect.stringMatching(/going through/),
    });
    expect(JSON.stringify(result)).not.toContain("old-token");
    const finished = m.writes.find(w => w.table === schema.appointments);
    expect(finished?.value).toMatchObject({ status: "completed" });
    expect(m.log).toHaveBeenCalledWith(1);
    expect(inserted()).toEqual([]);
    expect(
      m.writes.find(w => w.table === schema.notificationOutbox)
    ).toBeUndefined();
    // left pending for its webhook to record
    expect(m.requests[0].status).toBe("pending");
  });

  it("still finishes the sitting when Stripe does not answer, sending no link", async () => {
    m.requests = [lapsed()];
    m.stripe.checkout.sessions.retrieve.mockRejectedValue(
      Object.assign(new Error("connect ETIMEDOUT api.stripe.com"), {
        type: "StripeConnectionError",
      })
    );
    const result = await caller().requestPayment({
      appointmentId: 1,
      amountCents: 100,
      completeSession: true,
    });
    expect(result).toMatchObject({ requestId: null, token: null });
    expect(result.linkRefusal).toMatch(/could not be closed yet/);
    expect(result.linkRefusal).not.toMatch(/ETIMEDOUT|stripe/i);
    expect(
      m.writes.find(w => w.table === schema.appointments)?.value
    ).toMatchObject({ status: "completed" });
    expect(m.log).toHaveBeenCalledWith(1);
    expect(inserted()).toEqual([]);
  });

  it("still finishes the sitting when the lapsed link has a reference it did not make", async () => {
    m.requests = [{ ...lapsed(), stripeCheckoutSessionId: "py_legacy" }];
    const result = await caller().requestPayment({
      appointmentId: 1,
      amountCents: 100,
      completeSession: true,
    });
    expect(result).toMatchObject({ requestId: null, token: null });
    expect(result.linkRefusal).toMatch(/needs checking/);
    expect(m.log).toHaveBeenCalledWith(1);
  });

  it("lets a database fault while finishing roll everything back", async () => {
    m.requests = [lapsed()];
    m.stripe.checkout.sessions.retrieve.mockResolvedValue({
      status: "expired",
    });
    const fault = new Error("Deadlock found when trying to get lock");
    const db = await m.db();
    const update = db.update;
    db.update = (table: unknown) =>
      table === schema.paymentRequests
        ? {
            set: () => ({
              where: async () => {
                throw fault;
              },
            }),
          }
        : update(table);
    const error = await caller()
      .requestPayment({
        appointmentId: 1,
        amountCents: 100,
        completeSession: true,
      })
      .catch(e => e);
    // thrown on as the fault it is, never taken for a refusal the finish can carry on past
    expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(error.cause).toBe(fault);
    expect(m.log).not.toHaveBeenCalled();
  });

  it("still refuses a plain request when Stripe does not answer", async () => {
    m.requests = [lapsed()];
    const outage = Object.assign(new Error("timed out"), {
      type: "StripeConnectionError",
    });
    m.stripe.checkout.sessions.retrieve.mockRejectedValue(outage);
    await expect(
      caller().requestPayment({ appointmentId: 1, amountCents: 150000 })
    ).rejects.toBeTruthy();
    expect(inserted()).toEqual([]);
    expect(m.requests[0].status).toBe("pending");
  });

  it("checks a finish is allowed before touching Stripe", async () => {
    m.requests = [lapsed()];
    m.appointment.startTime = "2099-01-01 09:00:00";
    await expect(
      caller().requestPayment({
        appointmentId: 1,
        amountCents: 100,
        completeSession: true,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(m.stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
    expect(m.requests[0].status).toBe("pending");
  });

  it("checks the artist owns the sitting before touching Stripe", async () => {
    m.requests = [lapsed()];
    m.appointment.artistId = "other";
    await expect(
      caller().requestPayment({ appointmentId: 1, amountCents: 100 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
    expect(m.requests[0].status).toBe("pending");
  });
});

describe("requestPayment with a live link", () => {
  const live = () => ({ ...lapsed(), expiresAt: stored(20) });

  it("still refuses a second link", async () => {
    m.requests = [live()];
    await expect(
      caller().requestPayment({ appointmentId: 1, amountCents: 150000 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "A payment request is already pending for this session",
    });
    expect(m.stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
    expect(m.requests[0].status).toBe("pending");
    expect(inserted()).toEqual([]);
  });

  it("finishing the sitting returns the live link", async () => {
    m.requests = [live()];
    const result = await caller().requestPayment({
      appointmentId: 1,
      amountCents: 150000,
      completeSession: true,
    });
    expect(result).toMatchObject({ requestId: 5, token: "old-token" });
    expect(inserted()).toEqual([]);
  });
});

describe("requestPayment's push", () => {
  it.each(["cancelled", "no-show"])(
    "makes no link for a %s sitting, whose payment page would refuse it",
    async status => {
      m.appointment.status = status;
      await expect(
        caller().requestPayment({ appointmentId: 1, amountCents: 150000 })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(m.writes).toEqual([]);
    }
  );

  it("puts a card in the conversation and says which ways reached the client", async () => {
    m.appointment.conversationId = 11;
    const result = await caller().requestPayment({
      appointmentId: 1,
      amountCents: 150000,
    });
    const card = m.writes.find(w => w.table === schema.messages);
    expect(card!.value).toMatchObject({
      conversationId: 11,
      messageType: "system",
    });
    expect(JSON.parse(card!.value.metadata)).toMatchObject({
      type: "payment_request",
      bookingId: 1,
      amountCents: 150000,
      requestId: 42,
    });
    expect(result.reached).toEqual({
      conversation: true,
      email: false,
      alert: false,
    });
  });

  it("says the amount in Australian dollars and stores when it was sent", async () => {
    await caller().requestPayment({ appointmentId: 1, amountCents: 150000 });
    const push = m.writes.find(w => w.table === schema.notificationOutbox);
    expect(JSON.parse(push!.value.payloadJson).body).toBe(
      "Pay A$1,551.00, including the A$51.00 booking fee, for your sitting with Artist"
    );
    expect(inserted()[0].value).toMatchObject({ sendCount: 1 });
    expect(inserted()[0].value.lastSentAt).toMatch(
      /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/
    );
  });

  it("sends no push to a client who has blocked the artist, but still makes the link", async () => {
    m.blocked = true;
    const result = await caller().requestPayment({
      appointmentId: 1,
      amountCents: 150000,
    });
    expect(result).toMatchObject({ requestId: 42, token: "token-42" });
    expect(inserted()).toHaveLength(1);
    expect(m.writes.filter(w => w.table === schema.notificationOutbox)).toEqual(
      []
    );
  });

  it("finishing a sitting with a blocked client sends no push either", async () => {
    m.blocked = true;
    const result = await caller().requestPayment({
      appointmentId: 1,
      amountCents: 100,
      completeSession: true,
    });
    expect(result.token).toBe("token-42");
    expect(m.writes.filter(w => w.table === schema.notificationOutbox)).toEqual(
      []
    );
  });

  it("stores the expiry signed into the token", async () => {
    const expiry = Date.UTC(2026, 11, 20, 9, 30, 0);
    m.token.mockImplementation((id: number) => `${id}.${expiry}.signature`);
    await caller().requestPayment({ appointmentId: 1, amountCents: 150000 });
    const tokenWrite = m.writes.find(
      w =>
        w.table === schema.paymentRequests &&
        "token" in w.value &&
        !("amountCents" in w.value)
    );
    expect(tokenWrite!.value).toEqual({
      token: `42.${expiry}.signature`,
      expiresAt: "2026-12-20 09:30:00",
    });
  });
});

describe("resendPaymentRequest", () => {
  const HOUR = 3600_000;
  let blocked: boolean;
  let settingsReads: number;
  let tokenCount: number;
  /** The request the artist sent two hours ago, still live. */
  const sent = (over: Record<string, unknown> = {}) => ({
    id: 5,
    appointmentId: 1,
    artistId: "artist",
    clientId: "client",
    status: "pending",
    token: "old-token",
    amountCents: 150000,
    stripeCheckoutSessionId: null as string | null,
    createdAt: stored(-2),
    lastSentAt: stored(-2),
    expiresAt: stored(46),
    sendCount: 1,
    seenAt: stored(-1),
    ...over,
  });
  const resend = () => caller().resendPaymentRequest({ requestId: 5 });
  const pushes = () =>
    m.writes.filter(w => w.table === schema.notificationOutbox);

  beforeEach(() => {
    blocked = false;
    settingsReads = 0;
    tokenCount = 0;
    m.token.mockImplementation(
      (id: number) => `${id}.${Date.now() + 48 * HOUR}.sig${++tokenCount}`
    );
    const idOf = (condition: any) =>
      dialect.sqlToQuery(condition).params.find(p => typeof p === "number");
    // payment_requests reads are answered as MySQL would answer the rendered query
    const db: any = {
      select: () => ({
        from: (table: unknown) => ({
          where: (condition: any) => ({
            limit: async () =>
              table === schema.userBlocks && blocked
                ? [{ blockerId: "client" }]
                : [],
            for: async () => {
              if (table === schema.appointments) return [m.appointment];
              const { sql: text, params } = dialect.sqlToQuery(condition);
              if (text.includes("<=")) {
                const at = params.find(
                  p => typeof p === "string" && /^\d{4}-\d\d-\d\d /.test(p)
                ) as string;
                return m.requests.filter(
                  r => r.status === "pending" && r.expiresAt <= at
                );
              }
              if (text.includes("<>"))
                return m.requests.filter(
                  r =>
                    r.status === "pending" &&
                    r.appointmentId === params[0] &&
                    r.id !== params[2]
                );
              return m.requests.filter(r => r.id === params[0]);
            },
          }),
        }),
      }),
      query: {
        paymentRequests: {
          findFirst: async ({ where }: any) =>
            m.requests.find(r => r.id === idOf(where)),
        },
        offerBalanceCheckouts: { findFirst: async () => m.activeOffer },
        artistSettings: {
          findFirst: async () => {
            settingsReads++;
            return { userId: "artist", timeZone: "Australia/Melbourne" };
          },
        },
      },
      update: (table: unknown) => ({
        set: (value: any) => ({
          where: async (condition: any) => {
            m.writes.push({ table, value });
            if (table !== schema.paymentRequests) return;
            const { params } = dialect.sqlToQuery(condition);
            for (const r of m.requests)
              if (
                params.includes(r.id) &&
                (!params.includes("pending") || r.status === "pending")
              )
                Object.assign(r, value);
          },
        }),
      }),
      insert: (table: unknown) => ({
        values: async (value: any) => {
          m.writes.push({ table, value });
          return [{ insertId: 99 }];
        },
      }),
    };
    m.db.mockResolvedValue(db);
  });

  it("rotates the token, resets Seen and sends one push with the new link", async () => {
    m.requests = [sent()];
    const result = await resend();
    const row = m.requests[0];
    expect(row.token).toBe(`5.${row.token.split(".")[1]}.sig1`);
    expect(row.token).not.toBe("old-token");
    expect(result.paymentUrl).toMatch(new RegExp(`/pay/${row.token}$`));
    expect(result.paymentUrl).not.toContain("old-token");
    expect(row).toMatchObject({
      status: "pending",
      sendCount: 2,
      seenAt: null,
      stripeCheckoutSessionId: null,
    });
    // the stored expiry is the one inside the new token
    expect(row.expiresAt).toBe(
      new Date(Number(row.token.split(".")[1]))
        .toISOString()
        .slice(0, 19)
        .replace("T", " ")
    );
    expect(result).toMatchObject({ sendCount: 2 });
    expect(Date.parse(result.lastSentAt)).toBeGreaterThan(Date.now() - 60_000);
    expect(pushes()).toHaveLength(1);
    const payload = JSON.parse(pushes()[0].value.payloadJson);
    expect(payload).toMatchObject({
      targetUserId: "client",
      body: "Pay A$1,551.00, including the A$51.00 booking fee, for your sitting with Artist",
      url: result.paymentUrl,
    });
  });

  it("expires an open Checkout session on the old link before replacing it", async () => {
    m.requests = [sent({ stripeCheckoutSessionId: "cs_open" })];
    m.stripe.checkout.sessions.retrieve.mockResolvedValue({
      status: "open",
      payment_status: "unpaid",
    });
    await resend();
    expect(m.stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_open");
    expect(m.requests[0].stripeCheckoutSessionId).toBeNull();
  });

  it("refuses calmly while a payment on the old link is completing, changing nothing", async () => {
    m.requests = [sent({ stripeCheckoutSessionId: "cs_paying" })];
    m.stripe.checkout.sessions.retrieve.mockResolvedValue({
      status: "complete",
      payment_status: "paid",
    });
    const refusal = await resend().catch(e => e);
    expect(refusal).toMatchObject({ code: "CONFLICT" });
    expect(refusal.message).toMatch(/going through/);
    expect(m.requests[0]).toMatchObject({
      token: "old-token",
      sendCount: 1,
      stripeCheckoutSessionId: "cs_paying",
    });
    expect(pushes()).toEqual([]);
  });

  it("refuses within an hour of the last send, saying when it can go again", async () => {
    m.requests = [sent({ lastSentAt: stored(-0.5) })];
    const refusal = await resend().catch(e => e);
    expect(refusal).toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(refusal.message).toMatch(
      /^This link was sent less than an hour ago\. You can send it again from \d{1,2}:\d\d [ap]m\.$/
    );
    expect(settingsReads).toBe(1);
    expect(m.stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
    expect(m.writes).toEqual([]);
  });

  it("counts from when it was created for a link sent before tracking began", async () => {
    m.requests = [sent({ lastSentAt: null, createdAt: stored(-0.25) })];
    await expect(resend()).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
  });

  it("refuses after five sends", async () => {
    m.requests = [sent({ sendCount: 5 })];
    await expect(resend()).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message:
        "This link has been sent 5 times. Message them in the thread instead.",
    });
    expect(m.writes).toEqual([]);
  });

  it("refuses a paid link", async () => {
    m.requests = [sent({ status: "paid" })];
    await expect(resend()).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Already paid.",
    });
    expect(m.writes).toEqual([]);
  });

  it("refuses a closed link", async () => {
    m.requests = [sent({ status: "cancelled" })];
    await expect(resend()).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This link was closed. Send a new one.",
    });
    expect(m.writes).toEqual([]);
  });

  it("refuses a cancelled sitting", async () => {
    m.requests = [sent()];
    m.appointment.status = "cancelled";
    await expect(resend()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.writes).toEqual([]);
  });

  it("refuses when the balance has dropped below what the link asks for", async () => {
    m.requests = [sent()];
    m.appointment.totalPaidAmountCents = 100000;
    m.appointment.remainingBalanceCents = 100000;
    await expect(resend()).rejects.toMatchObject({
      code: "CONFLICT",
      message: "The balance changed. Send a new link.",
    });
    expect(m.writes).toEqual([]);
  });

  it("answers another artist's link as not found", async () => {
    m.requests = [sent({ artistId: "other" })];
    await expect(resend()).rejects.toMatchObject({ code: "NOT_FOUND" });
    m.requests = [sent()];
    m.appointment.artistId = "other";
    await expect(resend()).rejects.toMatchObject({ code: "NOT_FOUND" });
    m.requests = [];
    await expect(resend()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(m.writes).toEqual([]);
  });

  it("refuses clients", async () => {
    m.requests = [sent()];
    await expect(
      dashboardRouter
        .createCaller({
          user: { id: "client", role: "user" },
          req: {},
          res: {},
        } as any)
        .resendPaymentRequest({ requestId: 5 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("brings a lapsed link back with a new token, closing its old session first", async () => {
    m.requests = [
      sent({
        expiresAt: stored(-1),
        lastSentAt: stored(-49),
        stripeCheckoutSessionId: "cs_old",
      }),
    ];
    m.stripe.checkout.sessions.retrieve.mockResolvedValue({
      status: "open",
      payment_status: "unpaid",
    });
    await resend();
    expect(m.stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_old");
    expect(m.requests[0]).toMatchObject({ status: "pending", sendCount: 2 });
    expect(m.requests[0].expiresAt > stored(47)).toBe(true);
  });

  it("refuses an expired link while a newer link waits on the sitting", async () => {
    m.requests = [
      sent({ status: "expired", lastSentAt: stored(-50) }),
      sent({ id: 6, token: "newer", lastSentAt: stored(-3) }),
    ];
    await expect(resend()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.requests[0]).toMatchObject({ status: "expired", sendCount: 1 });
    expect(pushes()).toEqual([]);
  });

  it("replaces the link but sends no push when either of them has blocked the other", async () => {
    m.requests = [sent()];
    blocked = true;
    const result = await resend();
    expect(m.requests[0].token).not.toBe("old-token");
    expect(result.sendCount).toBe(2);
    expect(pushes()).toEqual([]);
  });

  it("cancels an offer checkout opened on the old link, and only that one", async () => {
    m.offers = true;
    m.requests = [sent()];
    m.activeOffer = { requestId: 5 };
    await resend();
    expect(m.cancelOffer).toHaveBeenCalledWith(expect.anything(), 1);
    m.cancelOffer.mockClear();
    m.requests = [sent({ id: 5, lastSentAt: stored(-3) })];
    m.activeOffer = { requestId: null };
    await resend();
    expect(m.cancelOffer).not.toHaveBeenCalled();
  });

  it("refuses calmly when the offer checkout is being paid, sending nothing", async () => {
    m.offers = true;
    m.requests = [sent()];
    m.activeOffer = { requestId: 5 };
    m.cancelOffer.mockRejectedValue(
      Object.assign(new Error("processing"), {
        type: "StripeInvalidRequestError",
      })
    );
    const refusal = await resend().catch(e => e);
    expect(refusal).toMatchObject({ code: "CONFLICT" });
    expect(refusal.message).toMatch(/going through/);
    expect(m.requests[0].token).toBe("old-token");
    expect(pushes()).toEqual([]);
  });

  it("checks the card checkout before cancelling an offer checkout, so a refusal cancels nothing in Stripe", async () => {
    m.offers = true;
    m.requests = [sent({ stripeCheckoutSessionId: "cs_paying" })];
    m.activeOffer = { requestId: 5 };
    m.stripe.checkout.sessions.retrieve.mockResolvedValue({
      status: "complete",
      payment_status: "paid",
    });
    const refusal = await resend().catch(e => e);
    expect(refusal).toMatchObject({ code: "CONFLICT" });
    expect(refusal.message).toMatch(/going through/);
    expect(m.cancelOffer).not.toHaveBeenCalled();
    expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(m.requests[0]).toMatchObject({
      token: "old-token",
      sendCount: 1,
      stripeCheckoutSessionId: "cs_paying",
    });
    expect(pushes()).toEqual([]);
  });

  it("a retry of a send whose answer was lost gets that send back, sending nothing more", async () => {
    m.requests = [sent()];
    const first = await resend();
    const token = m.requests[0].token;
    m.writes = [];
    // the same tap again, from a screen that still saw one send
    const retry = await caller().resendPaymentRequest({
      requestId: 5,
      sendCount: 1,
    });
    expect(retry).toEqual({
      paymentUrl: first.paymentUrl,
      expiresAt: new Date(
        m.requests[0].expiresAt.replace(" ", "T") + "Z"
      ).toISOString(),
      lastSentAt: new Date(
        m.requests[0].lastSentAt.replace(" ", "T") + "Z"
      ).toISOString(),
      sendCount: 2,
    });
    expect(m.requests[0]).toMatchObject({ token, sendCount: 2 });
    expect(m.writes).toEqual([]);
    expect(tokenCount).toBe(1);
  });

  it("still refuses a retry once the lost send is more than a few minutes old", async () => {
    m.requests = [sent({ sendCount: 2, lastSentAt: stored(-0.25) })];
    await expect(
      caller().resendPaymentRequest({ requestId: 5, sendCount: 1 })
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(m.writes).toEqual([]);
  });

  it("still refuses when the screen's count is not one behind the stored one", async () => {
    // sent twice since this screen looked: not the same tap
    m.requests = [sent({ sendCount: 3, lastSentAt: stored(-0.02) })];
    await expect(
      caller().resendPaymentRequest({ requestId: 5, sendCount: 1 })
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    // the screen already saw this send: a fresh tap, held to the hour
    m.requests = [sent({ sendCount: 2, lastSentAt: stored(-0.02) })];
    await expect(
      caller().resendPaymentRequest({ requestId: 5, sendCount: 2 })
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(m.writes).toEqual([]);
  });

  it("answers a retry on a link paid meanwhile as paid, not as sent", async () => {
    m.requests = [
      sent({ status: "paid", sendCount: 2, lastSentAt: stored(-0.02) }),
    ];
    await expect(
      caller().resendPaymentRequest({ requestId: 5, sendCount: 1 })
    ).rejects.toMatchObject({ code: "CONFLICT", message: "Already paid." });
  });

  it("sends normally with the screen's count when nothing went before", async () => {
    m.requests = [sent()];
    const result = await caller().resendPaymentRequest({
      requestId: 5,
      sendCount: 1,
    });
    expect(result.sendCount).toBe(2);
    expect(pushes()).toHaveLength(1);
  });

  it("a second tap straight after the first is refused, so the client gets one push", async () => {
    m.requests = [sent()];
    await resend();
    await expect(resend()).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    expect(pushes()).toHaveLength(1);
    expect(m.requests[0].sendCount).toBe(2);
  });
});
