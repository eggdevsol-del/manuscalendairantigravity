// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";

const m = vi.hoisted(() => ({ on: true, blocked: false }));
vi.mock("./email", () => ({
  emailAvailable: () => m.on,
  sendEmail: vi.fn(),
}));
vi.mock("./safety", () => ({ messagingBlocked: async () => m.blocked }));
import { queueCatalogueJob } from "./catalogueJobs";
import { tellCatalogueProblem } from "./catalogueAlerts";
import { queueEmail } from "./queueEmail";

function fakeDb(user: unknown = { email: "sam@example.com" }) {
  const inserted: any[] = [];
  let queued: unknown[] = [];
  return {
    inserted,
    already: () => void (queued = [{ id: 3 }]),
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => (table === schema.users ? [user] : queued),
        }),
      }),
    }),
    insert: () => ({
      values: async (v: unknown) => {
        inserted.push(v);
        return [{ insertId: inserted.length }];
      },
    }),
  } as any;
}
const input = {
  kind: "booking_confirmed_email" as const,
  toUserId: "c1",
  ids: { appointmentId: 5 },
  dedupeKey: "booking-5",
};
beforeEach(() => {
  m.on = true;
  m.blocked = false;
});

describe("queueEmail", () => {
  it("saves ids and never the address", async () => {
    const db = fakeDb();
    expect(await queueEmail(db, input)).toBe("queued");
    expect(db.inserted[0]).toMatchObject({
      eventType: "booking_confirmed_email",
      status: "pending",
    });
    expect(db.inserted[0].payloadJson).not.toContain("@");
    const payload = JSON.parse(db.inserted[0].payloadJson);
    expect(payload).toMatchObject({
      toUserId: "c1",
      ids: { appointmentId: 5 },
      dedupeKey: "booking-5",
    });
    expect(+new Date(payload.sendBefore)).toBeGreaterThan(Date.now());
  });
  it("keeps nothing for later while email is off", async () => {
    m.on = false;
    const db = fakeDb();
    expect(await queueEmail(db, input)).toBe("off");
    expect(db.inserted).toEqual([]);
  });
  it("says why it queued nothing", async () => {
    const twice = fakeDb();
    twice.already();
    expect(await queueEmail(twice, input)).toBe("duplicate");
    const noAddress = fakeDb({ email: null });
    expect(await queueEmail(noAddress, input)).toBe("no_address");
    m.blocked = true;
    const blocked = fakeDb();
    expect(await queueEmail(blocked, { ...input, fromUserId: "a1" })).toBe(
      "blocked"
    );
    expect([twice, noAddress, blocked].flatMap(db => db.inserted)).toEqual([]);
  });
  it("holds an email until its time and lets it live a day from then", async () => {
    const db = fakeDb();
    await queueEmail(db, {
      ...input,
      sendAfter: new Date("2027-01-01T10:15:00Z"),
    });
    expect(db.inserted[0].nextAttemptAt).toBe("2027-01-01 10:15:00");
    expect(JSON.parse(db.inserted[0].payloadJson).sendBefore).toBe(
      "2027-01-02T10:15:00.000Z"
    );
  });
});

describe("catalogue helpers", () => {
  it("queue one job at a time for a supplier", async () => {
    const db = fakeDb();
    const job = {
      eventType: "public_catalogue_import" as const,
      merchantId: 4,
      details: { storeUrl: "https://shop.example" },
    };
    expect(await queueCatalogueJob(db, job)).toEqual({
      jobId: 1,
      alreadyQueued: false,
    });
    expect(JSON.parse(db.inserted[0].payloadJson)).toEqual({
      merchantId: 4,
      storeUrl: "https://shop.example",
    });
    db.already();
    expect(await queueCatalogueJob(db, job)).toEqual({
      jobId: 3,
      alreadyQueued: true,
    });
    expect(db.inserted).toHaveLength(1);
  });
  it("tell a supplier about a problem once, by alert alone when email is off", async () => {
    const problem = {
      merchant: { id: 4, userId: "m1" },
      problem: "import_failed" as const,
      dedupeKey: "import-8",
    };
    const db = fakeDb();
    expect(await tellCatalogueProblem(db, problem)).toBe(true);
    expect(db.inserted.map((r: any) => r.eventType)).toEqual([
      "push_message",
      "catalogue_problem_email",
    ]);
    m.on = false;
    const off = fakeDb();
    await tellCatalogueProblem(off, problem);
    expect(off.inserted.map((r: any) => r.eventType)).toEqual(["push_message"]);
    off.already();
    expect(await tellCatalogueProblem(off, problem)).toBe(false);
    expect(off.inserted).toHaveLength(1);
  });
});
