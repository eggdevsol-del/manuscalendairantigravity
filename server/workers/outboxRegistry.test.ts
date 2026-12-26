// @vitest-environment node
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";

const m = vi.hoisted(() => ({
  email: vi.fn(),
  on: true,
  build: vi.fn(),
  outside: vi.fn(),
  elsewhere: [] as string[],
  db: null as any,
}));
vi.mock("../services/pushService", () => ({ sendPushNotification: vi.fn() }));
vi.mock("../services/supplierFulfilment", () => ({}));
vi.mock("../services/projectNaming", () => ({}));
vi.mock("../services/offerDelivery", () => ({}));
vi.mock("../services/email", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/email")>()),
  sendEmail: m.email,
  emailAvailable: () => m.on,
}));
vi.mock("../services/storeOrderAlerts", () => ({
  storeOrderEmails: { store_order_paid_email: m.build },
}));
vi.mock("../services/catalogueJobs", () => ({
  eventsRunElsewhere: () => m.elsewhere,
  startCatalogueWorker: () => {},
}));
vi.mock("../services/core", () => ({
  getDb: async () => {
    m.outside();
    return m.db;
  },
  withDatabaseTransaction: (work: (db: unknown) => unknown) => work(m.db),
  withDatabaseSavepoint: (work: (db: unknown) => unknown) => work(m.db),
}));
import { EmailSendError } from "../services/email";
import { CLAIM_MS, deliverOutboxItem, processOutbox } from "./outboxProcessor";

/** Answers selects by table; the outbox gives its row once. */
function fakeDb(rows: { item?: unknown; order?: unknown; user?: unknown }) {
  const updates: any[] = [];
  const wheres: SQL[] = [];
  let item = rows.item;
  return {
    updates,
    wheres,
    select: () => ({
      from: (table: unknown) => {
        const take = () => {
          if (table === schema.orders) return rows.order ? [rows.order] : [];
          if (table === schema.users) return rows.user ? [rows.user] : [];
          const found = item ? [item] : [];
          item = undefined;
          return found;
        };
        const chain: any = {
          where: (w: SQL) => (wheres.push(w), chain),
          orderBy: () => chain,
          limit: () => chain,
          for: async () => take(),
          then: (ok: any, no: any) => Promise.resolve(take()).then(ok, no),
        };
        return chain;
      },
    }),
    update: () => ({
      set: (values: unknown) => ({
        where: async () => void updates.push(values),
      }),
    }),
  };
}
const soon = () => new Date(Date.now() + 60000).toISOString();
const row = (
  over: Record<string, unknown> = {},
  eventType = "store_order_paid_email"
) =>
  ({
    id: 9,
    eventType,
    attemptCount: 0,
    payloadJson: JSON.stringify({
      toOrderId: 12,
      ids: { orderId: 12 },
      dedupeKey: "order-12-paid",
      sendBefore: soon(),
      ...over,
    }),
  }) as any;
const order = { buyerEmail: "sam@example.com", clientId: "c1" };

beforeEach(() => {
  vi.clearAllMocks();
  m.on = true;
  m.elsewhere = [];
  m.build.mockResolvedValue({ subject: "S", body: "B" });
  m.email.mockResolvedValue(undefined);
});

describe("registered emails", () => {
  it("are built from ids and sent to the address the order has now", async () => {
    const db = fakeDb({ order });
    await deliverOutboxItem(row(), db);
    expect(m.build).toHaveBeenCalledWith(db, { orderId: 12 });
    expect(m.email).toHaveBeenCalledWith(
      { to: "sam@example.com", subject: "S", body: "B" },
      "outbox-9-store_order_paid_email"
    );
  });
  it("fall back to the buyer's account when checkout gave no address", async () => {
    await deliverOutboxItem(
      row(),
      fakeDb({
        order: { buyerEmail: null, clientId: "c1" },
        user: { email: "account@example.com" },
      })
    );
    expect(m.email.mock.calls[0][0].to).toBe("account@example.com");
  });
  it("let a builder name another address and a reply address", async () => {
    m.build.mockResolvedValue({
      subject: "S",
      body: "B",
      to: "shop@example.com",
      replyTo: "buyer@example.com",
    });
    await deliverOutboxItem(row(), fakeDb({ order }));
    expect(m.email.mock.calls[0][0]).toMatchObject({
      to: "shop@example.com",
      replyTo: "buyer@example.com",
    });
  });
  it("send nothing, and finish, when there is nothing left to say", async () => {
    m.build.mockResolvedValue(null);
    await expect(
      deliverOutboxItem(row(), fakeDb({ order }))
    ).resolves.toBeUndefined();
    expect(m.email).not.toHaveBeenCalled();
  });
  it("still refuse an unknown type, including a name every object has", async () => {
    for (const type of ["unknown", "constructor"])
      await expect(
        deliverOutboxItem(row({}, type), fakeDb({}))
      ).rejects.toThrow("Unsupported");
  });
});

describe("the worker", () => {
  it.each([
    ["email is off", () => (m.on = false), row(), "Not sent: email is off"],
    [
      "it is too late",
      () => {},
      row({ sendBefore: "2020-01-01T00:00:00Z" }),
      "Not sent: it is too late to be useful",
    ],
    [
      "no time was saved",
      () => {},
      row({ sendBefore: undefined }),
      "Not sent: it is too late to be useful",
    ],
  ])("closes the row for good when %s", async (_n, arrange, item, reason) => {
    arrange();
    m.db = fakeDb({ item, order });
    await processOutbox();
    expect(m.email).not.toHaveBeenCalled();
    expect(m.db.updates).toEqual([
      expect.objectContaining({
        status: "failed",
        attemptCount: 5,
        lastError: reason,
      }),
    ]);
  });
  it("closes a row for a deleted account", async () => {
    m.db = fakeDb({
      item: row({ toOrderId: undefined, toUserId: "u1" }),
      user: { email: "deleted-u1@deleted.invalid" },
    });
    await processOutbox();
    expect(m.email).not.toHaveBeenCalled();
    expect(m.db.updates.at(-1)).toMatchObject({
      attemptCount: 5,
      lastError: "Not sent: there is no email address",
    });
  });
  it("retries an ordinary failure", async () => {
    m.email.mockRejectedValue(new Error("Email could not be delivered."));
    m.db = fakeDb({ item: row(), order });
    await processOutbox();
    expect(m.db.updates.at(-1)).toMatchObject({
      status: "failed",
      attemptCount: 1,
    });
  });
  it("leaves catalogue jobs alone only once their own runner is live", async () => {
    const asked = async () => {
      m.db = fakeDb({});
      await processOutbox();
      return new MySqlDialect().sqlToQuery(m.db.wheres[0]);
    };
    expect((await asked()).sql).not.toContain("not in");
    m.elsewhere = ["public_catalogue_import"];
    const query = await asked();
    expect(query.sql).toContain("not in");
    expect(query.params).toContain("public_catalogue_import");
  });
});

describe("emails in the queue", () => {
  const HOUR = 3600;
  const email = (over: Record<string, unknown> = {}) =>
    ({
      id: 11,
      eventType: "email",
      attemptCount: 0,
      ageSeconds: 60,
      payloadJson: JSON.stringify({
        to: "sam@example.com",
        subject: "S",
        body: "B",
        data: { refundId: "re_1" },
      }),
      ...over,
    }) as any;
  const run = async (item: unknown) => {
    m.db = fakeDb({ item });
    await processOutbox();
    return m.db.updates;
  };
  const due = (update: any) =>
    Date.parse(`${update.nextAttemptAt.replace(" ", "T")}Z`) - Date.now();

  it("are claimed and saved before anything is sent, then sent with no transaction", async () => {
    let atSend: any[] = [];
    m.email.mockImplementation(async () => {
      atSend = [...m.db.updates];
      expect(m.outside).toHaveBeenCalled();
    });
    const updates = await run(email());
    expect(atSend).toHaveLength(1);
    expect(atSend[0].attemptCount).toBe(1);
    expect(due(atSend[0])).toBeGreaterThan(CLAIM_MS - 5000);
    // finished: no address or words are left, but the refund can still be found
    expect(updates[1]).toMatchObject({
      status: "sent",
      payloadJson: '{"data":{"refundId":"re_1"}}',
    });
  });
  it("queued while email is off are closed, whatever their type, and lose their words", async () => {
    m.on = false;
    for (const eventType of [
      "email",
      "lead_claim_link",
      "supplier_order_email",
    ]) {
      const [closed, ...more] = await run(email({ eventType }));
      expect(more).toEqual([]);
      expect(closed).toMatchObject({
        attemptCount: 5,
        lastError: "Not sent: email is off",
      });
      if (eventType === "email") expect(closed.payloadJson).not.toContain("@");
    }
    expect(m.email).not.toHaveBeenCalled();
  });
  it("more than a day old are never sent", async () => {
    for (const ageSeconds of [24 * HOUR, 72 * HOUR, null]) {
      const [closed] = await run(email({ ageSeconds }));
      expect(closed.lastError).toBe("Not sent: it is too old to send");
    }
    expect(m.email).not.toHaveBeenCalled();
  });
  it("keep being tried through an outage, without reaching the limit", async () => {
    m.email.mockRejectedValue(new EmailSendError("temporary", 500, "x"));
    const updates = await run(email({ attemptCount: 4, ageSeconds: 2 * HOUR }));
    expect(updates.at(-1)).toMatchObject({
      attemptCount: 4,
      lastError: "Email service: temporary, 500 x",
    });
    expect(due(updates.at(-1))).toBeLessThanOrEqual(HOUR * 1000);
  });
  it("wait for a wrong key or unverified domain to be fixed", async () => {
    m.email.mockRejectedValue(
      new EmailSendError("account", 403, "invalid_api_key")
    );
    const updates = await run(email({ attemptCount: 4, ageSeconds: HOUR }));
    expect(updates.at(-1).attemptCount).toBe(4);
    expect(updates.at(-1).payloadJson).toBeUndefined();
    expect(due(updates.at(-1))).toBeGreaterThan(0);
  });
  it("are left alone while new when email is off here, as another server may send them", async () => {
    const asked = async () => {
      await run(undefined);
      return new MySqlDialect().sqlToQuery(m.db.wheres[0]);
    };
    expect((await asked()).sql).not.toContain("TIMESTAMPDIFF");
    m.on = false;
    const query = await asked();
    expect(query.sql).toMatch(
      /`eventType` not in \([^)]*\) or TIMESTAMPDIFF\(SECOND, `notification_outbox`\.`createdAt`, NOW\(\)\) >= \?/
    );
    for (const type of [
      "email",
      "lead_claim_link",
      "supplier_order_email",
      "store_order_paid_email",
    ])
      expect(query.params).toContain(type);
    expect(query.params).not.toContain("push_message");
    expect(query.params).toContain(15 * 60);
  });
  it("stop at once when refused for good", async () => {
    m.email.mockRejectedValue(new EmailSendError("permanent", 422, "x"));
    expect((await run(email())).at(-1).attemptCount).toBe(5);
  });
  it("wait for midnight UTC once the day's emails are used", async () => {
    m.email.mockRejectedValue(
      new EmailSendError("quota", 429, "daily_quota_exceeded")
    );
    expect((await run(email())).at(-1).nextAttemptAt).toMatch(/ 00:01:00$/);
  });
  it("never store an address from an error", async () => {
    m.email.mockRejectedValue(
      new Error("Failed query: x sam@example.com\nparams: sam@example.com")
    );
    expect((await run(email())).at(-1).lastError).not.toContain("example.com");
  });
  it("leave other jobs at five tries, inside the transaction", async () => {
    const updates = await run(
      email({ eventType: "unknown", attemptCount: 4, ageSeconds: 9e6 })
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ status: "failed", attemptCount: 5 });
  });
});
