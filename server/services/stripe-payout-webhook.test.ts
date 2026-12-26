// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";

const state = vi.hoisted(() => ({
  db: null as any,
  processed: new Set<string>(),
}));
vi.mock("./appointmentService", () => ({ createProcedureLog: vi.fn() }));
vi.mock("./core", async original => ({
  ...(await original<typeof import("./core")>()),
  getDb: async () => state.db,
}));
// The receipt wrapper is tested on its own; here it remembers each event id, as its receipt row does.
vi.mock("./webhookProcessing", () => ({
  processWebhookOnce: async (
    event: { id: string },
    handle: (db: any) => unknown
  ) => {
    if (state.processed.has(event.id)) return;
    await handle(state.db);
    state.processed.add(event.id);
  },
}));
import { handleStripeWebhook, REQUIRED_WEBHOOK_EVENTS, stripe } from "./stripe";

let inserts: { table: unknown; values: any }[];
let artist: any;
let login: string | null;
function database() {
  inserts = [];
  state.db = {
    query: { users: { findFirst: async () => ({ email: login }) } },
    select: () => ({
      from: () => ({
        where: () => ({
          then: (resolve: (rows: unknown[]) => unknown) =>
            Promise.resolve(resolve(artist ? [artist] : [])),
          for: async () => [],
        }),
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: any) => void inserts.push({ table, values }),
    }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  };
}

const payoutEvent = (type: string, o: Record<string, unknown> = {}) => ({
  id: `evt_${type}`,
  type,
  account: "acct_me",
  data: {
    object: {
      id: "po_1",
      object: "payout",
      amount: 50000,
      currency: "aud",
      failure_message: "account closed",
    },
  },
  ...o,
});

async function deliver(event: unknown) {
  vi.spyOn(stripe.webhooks, "constructEvent").mockReturnValue(event as any);
  const res = { status: vi.fn().mockReturnThis(), send: vi.fn() };
  await handleStripeWebhook(
    { headers: { "stripe-signature": "sig" }, body: Buffer.from("") } as any,
    res as any
  );
  return res;
}
const jobs = () =>
  inserts.filter(
    i =>
      i.table === schema.notificationOutbox &&
      i.values.eventType === "payout_reconcile"
  );

beforeEach(() => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("RESEND_API_KEY", "test");
  vi.stubEnv("EMAIL_FROM", "Tattoi <hi@x.test>");
  vi.spyOn(console, "log").mockImplementation(() => {});
  state.processed.clear();
  login = "login@example.test";
  artist = { userId: "me", businessEmail: "artist@example.test" };
  database();
});

describe("payout webhooks queue the payout dates job", () => {
  it("asks for payout.created, payout.updated and payout.reconciliation_completed beside paid and failed", () => {
    expect(REQUIRED_WEBHOOK_EVENTS).toEqual(
      expect.arrayContaining([
        "payout.created",
        "payout.updated",
        "payout.reconciliation_completed",
        "payout.paid",
        "payout.failed",
      ])
    );
  });

  it("queues one job for payout.created, and none when the event is replayed", async () => {
    const res = await deliver(payoutEvent("payout.created"));
    expect(res.status).toHaveBeenCalledWith(200);
    expect(jobs()).toHaveLength(1);
    expect(jobs()[0].values).toMatchObject({ status: "pending" });
    expect(JSON.parse(jobs()[0].values.payloadJson)).toEqual({
      account: "acct_me",
      payoutId: "po_1",
    });
    await deliver(payoutEvent("payout.created"));
    expect(jobs()).toHaveLength(1);
  });

  it("queues a job for payout.updated, payout.paid and payout.failed", async () => {
    for (const type of ["payout.updated", "payout.paid", "payout.failed"])
      await deliver(payoutEvent(type));
    expect(jobs()).toHaveLength(3);
  });

  it("queues one job when Stripe finishes reconciling a payout, and none on a replay", async () => {
    // the job links nothing while the payout's transaction list is still in progress; this event is
    // the one that says the list is now complete
    await deliver(payoutEvent("payout.reconciliation_completed"));
    expect(jobs()).toHaveLength(1);
    expect(JSON.parse(jobs()[0].values.payloadJson)).toEqual({
      account: "acct_me",
      payoutId: "po_1",
    });
    await deliver(payoutEvent("payout.reconciliation_completed"));
    expect(jobs()).toHaveLength(1);
  });

  it("still emails a Custom account artist on paid and failed", async () => {
    artist.stripeConnectAccountType = "custom";
    await deliver(payoutEvent("payout.paid"));
    await deliver(payoutEvent("payout.failed"));
    const emails = inserts.filter(i => i.values.eventType === "email");
    expect(emails).toHaveLength(2);
    expect(jobs()).toHaveLength(2);
  });

  it("queues no email while email is off", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    artist.stripeConnectAccountType = "custom";
    await deliver(payoutEvent("payout.paid"));
    await deliver(payoutEvent("payout.failed"));
    expect(inserts.filter(i => i.values.eventType === "email")).toEqual([]);
    expect(jobs()).toHaveLength(2);
  });

  it("emails the login address when there is no business one, and nobody when there is neither", async () => {
    const to = () =>
      inserts
        .filter(i => i.values.eventType === "email")
        .map(i => JSON.parse(i.values.payloadJson).to);
    artist = {
      userId: "me",
      businessEmail: "",
      stripeConnectAccountType: "custom",
    };
    await deliver(payoutEvent("payout.paid"));
    await deliver(payoutEvent("payout.failed"));
    expect(to()).toEqual(["login@example.test", "login@example.test"]);
    login = null;
    await deliver(payoutEvent("payout.failed", { id: "evt_later" }));
    expect(to()).toHaveLength(2);
  });

  it("queues nothing for a platform payout, which has no Connect account", async () => {
    for (const type of [
      "payout.created",
      "payout.updated",
      "payout.reconciliation_completed",
      "payout.paid",
      "payout.failed",
    ])
      await deliver(payoutEvent(type, { account: undefined }));
    expect(jobs()).toHaveLength(0);
  });
});
