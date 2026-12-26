// @vitest-environment node
/** A request sent signed out, whose emailed link nobody has opened: what the artist and client can do. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb, type MemoryDb } from "../services/testing/memoryDb";
import * as schema from "../../drizzle/schema";

const m = vi.hoisted(() => ({
  memory: null as any,
  removed: vi.fn(async (..._args: unknown[]) => 1),
}));
vi.mock("../db", () => ({
  getDb: async () => m.memory.db,
  getConversationById: async (id: number) =>
    m.memory.tables.conversations.find((c: any) => c.id === id),
  getPendingAppointmentsByConversation: async () => [],
  getConsultationsForUser: async () => m.memory.tables.consultations,
  updateConsultation: async (id: number, values: object) =>
    Object.assign(
      m.memory.tables.consultations.find((c: any) => c.id === id),
      values
    ),
  createMessage: async (row: any) => {
    const [result] = await m.memory.db.insert(schema.messages).values({
      ...row,
      createdAt: new Date().toISOString().slice(0, 19).replace("T", " "),
    });
    return { id: result.insertId, ...row };
  },
}));
vi.mock("../services/core", async original => ({
  ...(await original<typeof import("../services/core")>()),
  getDb: async () => m.memory.db,
  withDatabaseTransaction: async (work: any) => m.memory.db.transaction(work),
}));
vi.mock("../services/safety", async original => ({
  ...(await original<typeof import("../services/safety")>()),
  messagingBlocked: async () => false,
}));
vi.mock("../services/artistPaymentReadiness", () => ({
  artistCanAcceptPayments: async () => true,
}));
vi.mock("../services/busyTime", async original => ({
  ...(await original<typeof import("../services/busyTime")>()),
  firstBusyConflict: async () => null,
}));
vi.mock("../services/appointmentService", async original => ({
  ...(await original<typeof import("../services/appointmentService")>()),
  removeUnusedPlaceholderClients: m.removed,
}));
import { linkLeadToUser, mysqlDateTime } from "../services/leadClaim";
import { createDepositToken } from "../services/depositToken";
import { appointmentsRouter } from "./appointments";
import { funnelRouter } from "./funnel";
import { messagesRouter } from "./messages";
import { sessionPlansRouter } from "./sessionPlans";

const lead = (over: object = {}) => ({
  id: 7,
  artistId: "artist",
  clientId: null,
  conversationId: 101,
  clientName: "Sam",
  clientEmail: "sam@example.com",
  status: "new",
  depositAmount: 20000,
  createdAt: "2026-12-19 03:04:05",
  ...over,
});
const world = (over: Record<string, any[]> = {}): MemoryDb =>
  (m.memory = memoryDb({
    users: [{ id: "artist", role: "artist", name: "Jo" }],
    artistSettings: [
      {
        id: 1,
        userId: "artist",
        timeZone: "Australia/Brisbane",
        subscriptionTier: "free",
      },
    ],
    conversations: [{ id: 101, artistId: "artist", clientId: null, leadId: 7 }],
    leads: [lead()],
    consultations: [],
    messages: [],
    sessionPlans: [],
    sessionPlanItems: [],
    notification_outbox: [],
    lead_claim_links: [],
    payment_method_settings: [
      { id: 1, artistId: "artist", bankEnabled: 1, cashEnabled: 1 },
    ],
    ...over,
  }));
const outbox = () =>
  m.memory.tables.notification_outbox.map((r: any) => ({
    type: r.eventType,
    ...JSON.parse(r.payloadJson),
  }));
const links = () => m.memory.tables.lead_claim_links;
const ago = (hours: number) =>
  mysqlDateTime(new Date(Date.now() - hours * 3.6e6));
/** Links already written to Sam's address. Answers start with r or q, public ones are plain hex. */
const sent = (...list: [leadId: number, nonce: string, hours: number][]) =>
  list.map(([leadId, nonce, hours], i) => ({
    id: i + 1,
    leadId,
    email: "sam@example.com",
    nonce,
    createdAt: ago(hours),
    expiresAt: ago(hours - 168),
    usedAt: null,
  }));
const notEmailed = () =>
  sessionPlansRouter
    .createCaller(artist)
    .clientNotEmailed({ conversationId: 101 });
const artist = { user: { id: "artist", role: "artist", name: "Jo" } } as any;
const say = (content = "Hi Sam") =>
  messagesRouter
    .createCaller(artist)
    .send({ conversationId: 101, content, messageType: "text" });
beforeEach(() => {
  m.removed.mockClear();
  vi.stubEnv("JWT_SECRET", "test-secret-for-this-file-only-0123456789");
  vi.stubEnv("RESEND_API_KEY", "test");
  vi.stubEnv("EMAIL_FROM", "Tattoi <hi@x.test>");
});

describe("an artist's reply", () => {
  it("is saved and emails the client their link once, not once a message", async () => {
    world();
    await say();
    await say("And one more thing");
    expect(m.memory.tables.messages).toHaveLength(2);
    expect(outbox()).toEqual([
      expect.objectContaining({
        type: "lead_claim_link",
        claimId: 1,
        reason: "reply",
      }),
    ]);
    expect(links()).toEqual([
      expect.objectContaining({ leadId: 7, email: "sam@example.com" }),
    ]);
    // the words stay in the app, and the request is still nobody's until the link is opened
    expect(JSON.stringify(outbox())).not.toContain("Hi Sam");
    expect(m.memory.tables.conversations[0].clientId).toBeNull();
  });
  it("still emails when the public form has used its three links for the address", async () => {
    world({ lead_claim_links: sent([7, "a1", 1], [8, "b2", 1], [9, "c3", 1]) });
    await expect(say()).resolves.toMatchObject({ clientEmail: "queued" });
    expect(links()).toHaveLength(4);
    expect(await notEmailed()).toEqual({ notEmailed: false, emailOff: false });
  });
  it("tells the artist when the address has had its answers for the day, and tries again on the next message", async () => {
    world({
      lead_claim_links: sent(
        ...[11, 12, 13, 14, 15, 16].map((id): [number, string, number] => [
          id,
          "r1",
          23.99,
        ])
      ),
    });
    await expect(say()).resolves.toMatchObject({ clientEmail: "limit" });
    expect(outbox()).toEqual([]);
    expect(await notEmailed()).toEqual({ notEmailed: true, emailOff: false });
    // the day has passed for the others: the next message is not held back by the first
    for (const link of links()) link.createdAt = ago(25);
    await expect(say("Hello?")).resolves.toMatchObject({
      clientEmail: "queued",
    });
    expect(await notEmailed()).toEqual({ notEmailed: false, emailOff: false });
  });
  it("sends one reply email a day for a request, and none just after its quote email", async () => {
    world({ lead_claim_links: sent([7, "r1", 10]) });
    await expect(say()).resolves.toMatchObject({ clientEmail: "already" });
    world({ lead_claim_links: sent([7, "q1", 1]) });
    await expect(say()).resolves.toMatchObject({ clientEmail: "already" });
    world({ lead_claim_links: sent([7, "q1", 10]) });
    await expect(say()).resolves.toMatchObject({ clientEmail: "queued" });
  });
  it("answers only this conversation's request, not every unclaimed one", async () => {
    world({
      consultations: [
        {
          id: 1,
          artistId: "artist",
          clientId: null,
          conversationId: 101,
          status: "pending",
        },
        {
          id: 2,
          artistId: "artist",
          clientId: null,
          conversationId: 102,
          status: "pending",
        },
      ],
    });
    await say();
    expect(m.memory.tables.consultations[1].status).toBe("pending");
  });
  it("is refused in plain words when there is nobody to email", async () => {
    world({ leads: [] });
    await expect(say()).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(m.memory.tables.messages).toEqual([]);
  });
});

describe("a quote", () => {
  const create = () =>
    sessionPlansRouter.createCaller(artist).create({
      conversationId: 101,
      sessions: [
        {
          sessionIndex: 1,
          startsAt: "2099-02-02T00:00:00Z",
          durationMinutes: 60,
          estimateCents: 10000,
          depositCents: 2500,
        },
      ],
      scheduling: { frequency: "weekly", timeZone: "Australia/Brisbane" },
      confirmedOutsideHours: [
        "2099-02-02T00:00:00.000Z/2099-02-02T01:00:00.000Z",
      ],
    } as any);
  it("is kept under a record nobody can sign in to, emailed, then moved by the claim", async () => {
    // a reply today does not stop the quote's own email
    const memory = world({ lead_claim_links: sent([7, "r1", 1]) });
    await expect(create()).resolves.toMatchObject({ clientEmail: "queued" });
    const [plan] = memory.tables.sessionPlans;
    expect(plan.clientId).toBe("client_lead_7");
    const guest = memory.tables.users.find(u => u.id === "client_lead_7")!;
    expect(guest).toMatchObject({ name: "Sam", role: "client" });
    expect(guest.email ?? null).toBeNull();
    expect(guest.password ?? null).toBeNull();
    expect(memory.tables.conversations[0].clientId).toBeNull();
    expect(outbox()).toEqual([
      expect.objectContaining({ type: "lead_claim_link", reason: "quote" }),
    ]);
    await linkLeadToUser(
      memory.db,
      { id: 7, conversationId: 101 } as any,
      "user_1"
    );
    expect(memory.tables.sessionPlans[0].clientId).toBe("user_1");
    expect(m.removed).toHaveBeenCalledWith(memory.db, ["client_lead_7"]);
  });
  it("answers what they asked for, wherever it was started from, and nobody else's request", async () => {
    const request = (id: number, over: object) => ({
      id,
      artistId: "artist",
      clientId: null,
      conversationId: 101,
      status: "pending",
      ...over,
    });
    const memory = world({
      consultations: [
        request(1, {}),
        request(2, { clientId: "mia", conversationId: 102 }),
        request(3, { artistId: "someone" }),
        request(4, { status: "cancelled" }),
      ],
    });
    await create();
    const states = () => memory.tables.consultations.map(c => c.status);
    expect(states()).toEqual(["responded", "pending", "pending", "cancelled"]);
    // signed in: every waiting request of theirs to this artist
    const known = world({
      users: [
        { id: "artist", role: "artist", name: "Jo" },
        { id: "mia", role: "client", name: "Mia" },
      ],
      conversations: [{ id: 101, artistId: "artist", clientId: "mia" }],
      leads: [],
      consultations: [
        request(1, { clientId: "mia", conversationId: 90 }),
        request(2, { clientId: "sam", conversationId: 91 }),
      ],
    });
    await create();
    expect(known.tables.consultations.map(c => c.status)).toEqual([
      "responded",
      "pending",
    ]);
  });
});

describe("a reminder about a quote nobody has claimed", () => {
  const plan = {
    id: 5,
    artistId: "artist",
    clientId: "client_lead_7",
    conversationId: 101,
    status: "pending",
    source: null,
    expiresAt: null,
    nudgedAt: null,
  };
  const remind = () =>
    sessionPlansRouter.createCaller(artist).remind({ sessionPlanId: 5 });
  it("is emailed with its own reason, and never pushed to a record nobody can open", async () => {
    // today's quote email and a full day of answers elsewhere do not stop it
    const memory = world({
      sessionPlans: [{ ...plan }],
      lead_claim_links: sent(
        [7, "q1", 1],
        ...[11, 12, 13, 14, 15].map((id): [number, string, number] => [
          id,
          "r1",
          2,
        ])
      ),
    });
    await expect(remind()).resolves.toMatchObject({
      nudgedAt: expect.any(String),
    });
    expect(outbox()).toEqual([
      { type: "lead_claim_link", claimId: 7, reason: "reminder" },
    ]);
    expect(links()[6].nonce).toMatch(/^m[0-9a-f]{63}$/);
    expect(memory.tables.sessionPlans[0].nudgedAt).toBeTruthy();
    expect(memory.tables.messages).toHaveLength(1);
    // and it leaves the day's answers as they were
    await expect(say()).resolves.toMatchObject({ clientEmail: "already" });
  });
  it("is refused in plain words, with nothing recorded, when no email can go out", async () => {
    for (const over of [
      {
        lead_claim_links: sent([11, "m1", 1], [12, "l1", 2], [13, "m1", 3]),
      },
      { leads: [lead({ clientEmail: "" })] },
    ]) {
      const memory = world({ sessionPlans: [{ ...plan }], ...over });
      await expect(remind()).rejects.toMatchObject({
        code: "TOO_MANY_REQUESTS",
        message:
          "No reminder was sent: we could not email them again today. Contact them yourself.",
      });
      expect(outbox()).toEqual([]);
      expect(memory.tables.messages).toEqual([]);
      expect(memory.tables.sessionPlans[0].nudgedAt).toBeNull();
    }
  });
  it("says they were already emailed when the request's other quote was just reminded about", async () => {
    const memory = world({
      sessionPlans: [{ ...plan }],
      lead_claim_links: sent([7, "m1", 0.1]),
    });
    await expect(remind()).rejects.toMatchObject({
      message:
        "They were emailed a reminder in the last 12 hours, and its link opens this quote too.",
    });
    expect(outbox()).toEqual([]);
    expect(memory.tables.sessionPlans[0].nudgedAt).toBeNull();
  });
  it("does not count a quote email from this morning when tonight's reply had none", async () => {
    world({
      lead_claim_links: sent(
        [7, "q1", 8],
        ...[11, 12, 13, 14, 15].map((id): [number, string, number] => [
          id,
          "r1",
          3,
        ])
      ),
    });
    await expect(say()).resolves.toMatchObject({ clientEmail: "limit" });
    expect(await notEmailed()).toEqual({ notEmailed: true, emailOff: false });
  });
  it("says no email went out, and queues none, while the server cannot send email", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    world({ lead_claim_links: [] });
    await expect(say()).resolves.toMatchObject({ clientEmail: "off" });
    expect(await notEmailed()).toEqual({ notEmailed: true, emailOff: true });
  });
  it("does not count as an email about a later message that had none", async () => {
    world({
      lead_claim_links: sent(
        [7, "m1", 2],
        ...[11, 12, 13, 14, 15, 16].map((id): [number, string, number] => [
          id,
          "r1",
          3,
        ])
      ),
    });
    await expect(say()).resolves.toMatchObject({ clientEmail: "limit" });
    expect(await notEmailed()).toEqual({ notEmailed: true, emailOff: false });
  });
});

describe("a deposit the client says they paid", () => {
  const report = () =>
    funnelRouter
      .createCaller({ user: null } as any)
      .confirmDeposit({ token: createDepositToken(7), paymentMethod: "bank" });
  it("tells the artist once, however often it is sent", async () => {
    const memory = world({ leads: [lead({ status: "deposit_requested" })] });
    await report();
    await report();
    expect(memory.tables.leads[0]).toMatchObject({
      status: "deposit_pending",
      depositMethod: "bank_transfer",
    });
    expect(outbox()).toHaveLength(1);
    expect(outbox()[0]).toMatchObject({
      targetUserId: "artist",
      url: "/lead/7",
      body: "Sam says they paid A$200.00 by bank transfer. Check it, then mark it paid.",
    });
    expect(memory.tables.messages).toHaveLength(1);
  });
  it("is marked paid by the artist even when no dates are booked yet, and a card deposit is left alone", async () => {
    const memory = world({
      appointments: [],
      leads: [
        lead({ status: "deposit_pending", depositMethod: "bank_transfer" }),
        lead({ id: 8, status: "deposit_pending", depositMethod: "stripe" }),
      ],
    });
    const mark = () =>
      appointmentsRouter
        .createCaller(artist)
        .confirmDeposit({ conversationId: 101 });
    await expect(mark()).resolves.toEqual({ success: true, count: 0 });
    expect(memory.tables.leads.map(l => l.status)).toEqual([
      "deposit_verified",
      "deposit_pending",
    ]);
    expect(memory.tables.leads[0].depositVerifiedAt).toBeTruthy();
    await expect(mark()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
