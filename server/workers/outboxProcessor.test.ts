// @vitest-environment node
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({ push: vi.fn(), email: vi.fn() }));
vi.mock("../services/pushService", () => ({
  sendPushNotification: mocks.push,
}));
vi.mock("../services/email", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/email")>()),
  sendEmail: mocks.email,
}));
import {
  deliverOutboxItem,
  DISPUTE_CHECK_MS,
  startOutboxWorker,
} from "./outboxProcessor";
const item = (eventType: string, payload: unknown) =>
  ({ id: 42, eventType, payloadJson: JSON.stringify(payload) }) as any;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.push.mockResolvedValue({ success: true });
  mocks.email.mockResolvedValue(undefined);
});
describe("outbox delivery", () => {
  it("rejects unsupported jobs instead of claiming they were sent", async () => {
    await expect(deliverOutboxItem(item("unknown", {}), {})).rejects.toThrow(
      "Unsupported"
    );
  });
  it("does not silently deliver malformed pushes or emails", async () => {
    await expect(
      deliverOutboxItem(item("push_message", {}), {})
    ).rejects.toThrow();
    await expect(
      deliverOutboxItem(item("email", {}), {})
    ).rejects.toThrow("Not sent: there is no email address");
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.email).not.toHaveBeenCalled();
  });
  it("uses the durable job ID as the email retry identity", async () => {
    const job = item("email", {
      to: "client@example.test",
      subject: "Booking",
      body: "Confirmed",
    });
    await deliverOutboxItem(job, {});
    await deliverOutboxItem(job, {});
    expect(mocks.email).toHaveBeenNthCalledWith(
      1,
      JSON.parse(job.payloadJson),
      "outbox-42"
    );
    expect(mocks.email).toHaveBeenNthCalledWith(
      2,
      JSON.parse(job.payloadJson),
      "outbox-42"
    );
  });
  it("names a push by its job, so a retry is known as the same alert", async () => {
    await deliverOutboxItem(
      item("push_message", { targetUserId: "user", body: "Notification" }),
      {}
    );
    expect(mocks.push).toHaveBeenCalledWith(
      "user",
      expect.objectContaining({ dedupeKey: "outbox-42" })
    );
  });
  it("propagates provider failure for retry", async () => {
    mocks.push.mockResolvedValue({ success: false });
    await expect(
      deliverOutboxItem(
        item("push_message", { targetUserId: "user", body: "Notification" }),
        {}
      )
    ).rejects.toThrow("did not succeed");
  });
  it("closes an alert for someone with no device instead of retrying it", async () => {
    mocks.push.mockResolvedValue({
      success: false,
      outcome: "no_device",
      notSentReason: "no device has alerts on",
    });
    await expect(
      deliverOutboxItem(
        item("push_message", { targetUserId: "user", body: "Notification" }),
        {}
      )
    ).rejects.toMatchObject({
      name: "OutboxNotSent",
      message: "Not sent: no device has alerts on",
    });
  });
});
const payouts = vi.hoisted(() => ({ reconcile: vi.fn() }));
vi.mock("../services/payoutReconcile", () => ({
  reconcilePayout: payouts.reconcile,
}));
describe("payout dates", () => {
  it("runs the payout reconcile job with the account and payout it names", async () => {
    payouts.reconcile.mockResolvedValue({ outcome: "linked" });
    const db = { marker: true };
    await deliverOutboxItem(
      item("payout_reconcile", { account: "acct_a", payoutId: "po_1" }),
      db
    );
    expect(payouts.reconcile).toHaveBeenCalledWith(db, "acct_a", "po_1");
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.email).not.toHaveBeenCalled();
  });
  it("lets a Stripe failure reach the outbox so the job is retried", async () => {
    payouts.reconcile.mockRejectedValue(new Error("Stripe is unavailable"));
    await expect(
      deliverOutboxItem(
        item("payout_reconcile", { account: "acct_a", payoutId: "po_1" }),
        {}
      )
    ).rejects.toThrow("Stripe is unavailable");
  });
});
describe("emailed claim links", () => {
  const nonce = "c".repeat(64);
  const inAWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  const row = (over: Record<string, unknown> = {}) => ({
    id: 41,
    leadId: 7,
    email: "sam@example.com",
    nonce,
    expiresAt: inAWeek,
    usedAt: null,
    usedByUserId: null,
    createdAt: "2026-12-19 09:00:00",
    ...over,
  });
  const db = (link: unknown, others: Record<string, any>[] = []) => ({
    // the earlier-links count: same address, lower id, inside the 24 hours before this row
    select: () => ({
      from: () => ({
        where: async (condition: unknown) => {
          const { MySqlDialect } = await import("drizzle-orm/mysql-core");
          const { params } = new MySqlDialect().sqlToQuery(condition as any);
          const [email, id, since] = params as [string, number, string];
          return [
            {
              n: others.filter(
                r => r.email === email && r.id < id && r.createdAt > since
              ).length,
            },
          ];
        },
      }),
    }),
    query: {
      leadClaimLinks: { findFirst: vi.fn(async () => link) },
      leads: { findFirst: async () => ({ id: 7, artistId: "artist-a" }) },
      artistSettings: {
        findFirst: async () => ({
          businessName: "Fine Line Rooms",
          timeZone: "Australia/Brisbane",
        }),
      },
      users: { findFirst: async () => ({ name: "Mia Rossi" }) },
    },
  });
  const job = item("lead_claim_link", { claimId: 41 });
  beforeEach(() => {
    vi.stubEnv("APP_URL", "https://app.example.test");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("sends the link rebuilt from the row, the same on a retry, keyed by the job", async () => {
    const { claimToken } = await import("../services/leadClaim");
    const store = db(row());
    await deliverOutboxItem(job, store);
    await deliverOutboxItem(job, store);
    expect(mocks.email).toHaveBeenCalledTimes(2);
    const [first, key] = mocks.email.mock.calls[0];
    const [second] = mocks.email.mock.calls[1];
    expect(key).toBe("outbox-42");
    expect(second).toEqual(first);
    expect(first).toMatchObject({
      to: "sam@example.com",
      subject: "Follow your tattoo request",
    });
    const token = claimToken(41, nonce);
    expect(first.body).toContain(
      `https://app.example.test/claim?t=${encodeURIComponent(token)}`
    );
    expect(first.body).toContain("Fine Line Rooms");
    expect(first.body).toContain(
      "If you didn't send a request, ignore this email."
    );
    // the job's payload never held the token or the nonce
    expect(job.payloadJson).toBe(JSON.stringify({ claimId: 41 }));
    expect(job.payloadJson).not.toContain(token.split(".")[1]);
    expect(job.payloadJson).not.toContain(nonce);
  });

  it("says the artist replied or sent a quote when the link goes out with their answer", async () => {
    const send = async (reason: string, mark: string) => {
      mocks.email.mockClear();
      await deliverOutboxItem(
        item("lead_claim_link", { claimId: 41, reason }),
        db(row({ nonce: mark + "c".repeat(63) }))
      );
      return mocks.email.mock.calls[0][0];
    };
    const quote = await send("quote", "q");
    expect(quote.subject).toBe("Fine Line Rooms sent you a quote");
    expect(quote.body).toContain("https://app.example.test/claim?t=");
    expect((await send("reply", "r")).subject).toBe(
      "Fine Line Rooms replied to your tattoo request"
    );
    const reminder = await send("reminder", "m");
    expect(reminder.subject).toBe("Your quote from Fine Line Rooms is waiting");
    expect(reminder.body).toContain("Pay it to book the dates.");
    const lapsed = await send("lapsed", "l");
    expect(lapsed.subject).toBe("Your quote from Fine Line Rooms has lapsed");
    expect(lapsed.body).toContain("its dates are free again");
    expect(lapsed.body).toContain("https://app.example.test/claim?t=");
  });

  it("gives the expiry on the artist's clock", async () => {
    await deliverOutboxItem(job, db(row({ expiresAt: "2027-03-02 00:00:00" })));
    expect(mocks.email.mock.calls[0][0].body).toContain(
      "Tuesday 2 March, 10:00 AM"
    );
  });

  it("skips a used, expired or deleted link and marks the job done", async () => {
    for (const link of [
      row({ usedAt: "2026-12-19 10:00:00", usedByUserId: "user_1" }),
      row({ expiresAt: "2020-01-01 00:00:00" }),
      undefined,
    ])
      await expect(deliverOutboxItem(job, db(link))).resolves.toBeUndefined();
    expect(mocks.email).not.toHaveBeenCalled();
  });

  it("sends only the first three links to one address in 24 hours, even when all were written", async () => {
    const at = (id: number, createdAt: string) =>
      row({ id, nonce: String(id).repeat(64).slice(0, 64), createdAt });
    // four requests at the same moment each passed the count at write time
    const rows = [
      at(41, "2026-12-19 09:00:00"),
      at(42, "2026-12-19 09:00:00"),
      at(43, "2026-12-19 09:00:01"),
      at(44, "2026-12-19 09:00:01"),
    ];
    // delivered newest first, as rows that commit out of order would be: the answer is the same
    for (const link of [...rows].reverse())
      await expect(
        deliverOutboxItem(
          item("lead_claim_link", { claimId: link.id }),
          db(link, rows)
        )
      ).resolves.toBeUndefined();
    expect(mocks.email).toHaveBeenCalledTimes(3);
    const sentTo = mocks.email.mock.calls.map(([email]) => email.body);
    const { claimToken } = await import("../services/leadClaim");
    expect(sentTo.some(body => body.includes(claimToken(44, rows[3].nonce))))
      .toBe(false);
    // another address, and links older than a day, do not count
    mocks.email.mockClear();
    const elsewhere = [
      { ...rows[0], email: "other@example.com" },
      { ...rows[1], createdAt: "2026-12-18 08:59:59" },
      { ...rows[2], createdAt: "2026-12-18 09:00:00" },
    ];
    await deliverOutboxItem(job, db(at(45, "2026-12-19 09:00:00"), elsewhere));
    expect(mocks.email).toHaveBeenCalledTimes(1);
  });

  it("lets a missing APP_URL or a provider failure reach the outbox for retry", async () => {
    vi.stubEnv("APP_URL", "");
    vi.stubEnv("VITE_APP_URL", "");
    await expect(deliverOutboxItem(job, db(row()))).rejects.toThrow("APP_URL");
    vi.stubEnv("APP_URL", "https://app.example.test");
    mocks.email.mockRejectedValue(new Error("Email could not be delivered."));
    await expect(deliverOutboxItem(job, db(row()))).rejects.toThrow(
      "could not be delivered"
    );
  });
});
const timers = vi.hoisted(() => ({ settle: vi.fn() }));
vi.mock("../services/disputeRecovery", () => ({
  settleDueDisputes: timers.settle,
}));
vi.mock("../services/projectNaming", () => ({
  startProjectNamingWorker: () => {},
}));
vi.mock("../services/offerDelivery", () => ({
  processOfferDeliveries: async () => {},
}));
describe("the worker's timers", () => {
  it("looks for due dispute recoveries every ten minutes, once however often it is started, and outlives a failure", async () => {
    vi.useFakeTimers();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      startOutboxWorker();
      startOutboxWorker();
      timers.settle.mockRejectedValueOnce(new Error("no database"));
      await vi.advanceTimersByTimeAsync(DISPUTE_CHECK_MS - 1);
      expect(timers.settle).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await vi.dynamicImportSettled();
      expect(timers.settle).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(DISPUTE_CHECK_MS);
      await vi.dynamicImportSettled();
      expect(timers.settle).toHaveBeenCalledTimes(2);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      logged.mockRestore();
    }
  });
});
// lane b9-supplier-fulfilment
const supplier = vi.hoisted(() => ({ notify: vi.fn(), fulfil: vi.fn() }));
vi.mock("../services/supplierFulfilment", () => ({
  notifySupplierByEmail: supplier.notify,
  fulfilSupplierOrder: supplier.fulfil,
}));
describe("supplier order emails", () => {
  it("runs the supplier email for the order the job names, inside the job's transaction", async () => {
    supplier.notify.mockResolvedValue("sent");
    const db = { marker: true };
    await deliverOutboxItem(item("supplier_order_email", { orderId: 41 }), db);
    expect(supplier.notify).toHaveBeenCalledWith(db, 41);
    expect(supplier.fulfil).not.toHaveBeenCalled();
    // the service sends; the worker never mails the supplier itself
    expect(mocks.email).not.toHaveBeenCalled();
  });
  it("still sends a store supplier's order to its store", async () => {
    supplier.fulfil.mockResolvedValue(undefined);
    const db = { marker: true };
    await deliverOutboxItem(item("shopify_supplier_order", { orderId: 7 }), db);
    expect(supplier.fulfil).toHaveBeenCalledWith(db, 7);
    expect(supplier.notify).not.toHaveBeenCalled();
  });
  it("lets a failed send reach the outbox so the job is retried", async () => {
    supplier.notify.mockRejectedValue(
      new Error("The delivery address for this order is not recorded yet.")
    );
    await expect(
      deliverOutboxItem(item("supplier_order_email", { orderId: 41 }), {})
    ).rejects.toThrow("delivery address");
  });
});
