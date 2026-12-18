// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const m = vi.hoisted(() => ({
  db: vi.fn(),
  log: vi.fn(),
  appointment: {} as any,
  requests: [] as any[],
  writes: [] as { table: unknown; value: any }[],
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
  offersEnabled: () => false,
}));
vi.mock("../services/appointmentService", () => ({
  createProcedureLog: m.log,
}));
vi.mock("../services/paymentRequestToken", () => ({
  createPaymentRequestToken: (id: number) => `token-${id}`,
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
