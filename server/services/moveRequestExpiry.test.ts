// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import * as s from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "./whereTestKit";

const m = vi.hoisted(() => ({
  fake: null as unknown as FakeDatabase,
  failFor: null as number | null,
}));
vi.mock("./core", () => ({
  getDb: async () => m.fake.db,
  withDatabaseTransaction: (work: (tx: unknown) => Promise<unknown>) =>
    m.fake.transaction(work),
}));
vi.mock("./notify", async original => {
  const real = await original<typeof import("./notify")>();
  return {
    ...real,
    postSystemMessage: async (db: any, input: any) => {
      if (input.metadata.requestId === m.failFor)
        throw new Error("The message could not be written");
      return real.postSystemMessage(db, input);
    },
  };
});

import {
  EXPIRED_TEXT,
  MOVE_EXPIRY_BATCH,
  expireMoveRequests,
  expireMoveRequestsStep,
} from "./moveRequestExpiry";

const NOW = new Date("2027-05-10T12:00:00Z");
const stamp = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const at = (seconds: number) => stamp(new Date(+NOW + seconds * 1000));
const request = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  appointmentId: 40 + id,
  artistId: "artist",
  clientId: "client",
  conversationId: 9,
  status: "pending",
  initiator: "client",
  startsAt: at(86400),
  endsAt: at(90000),
  expiresAt: at(-60),
  termsJson: "{}",
  resolvedAt: null,
  ...over,
});
const world = (rows: object[]) =>
  fakeDatabase(
    { reschedule_requests: rows, messages: [], conversations: [{ id: 9 }] },
    s
  );
const statuses = () =>
  Object.fromEntries(
    m.fake.tables.reschedule_requests.map(r => [r.id, r.status])
  );

beforeEach(() => {
  m.failFor = null;
});

it("closes the pending requests whose time ran out, once each, with one line in the thread", async () => {
  m.fake = world([
    request(1),
    request(2, { expiresAt: at(0), initiator: "artist" }),
    request(3, { expiresAt: at(1) }),
    request(4, { status: "accepted" }),
    request(5, { status: "declined", expiresAt: at(-3600) }),
  ]);
  expect(await expireMoveRequests(NOW)).toEqual({ expired: 2, failed: 0 });
  expect(statuses()).toEqual({
    1: "expired",
    2: "expired",
    3: "pending",
    4: "accepted",
    5: "declined",
  });
  expect(m.fake.tables.reschedule_requests[0].resolvedAt).toBe(stamp(NOW));
  const lines = m.fake.tables.messages;
  expect(lines).toHaveLength(2);
  expect(lines.map(l => l.senderId)).toEqual(["client", "artist"]);
  for (const line of lines) {
    expect(line).toMatchObject({
      content: EXPIRED_TEXT,
      messageType: "system",
    });
    expect(JSON.parse(line.metadata)).toMatchObject({
      type: "reschedule_update",
      status: "expired",
    });
  }
  // a second run, or a second server, finds nothing to do
  expect(await expireMoveRequests(NOW)).toEqual({ expired: 0, failed: 0 });
  expect(m.fake.tables.messages).toHaveLength(2);
});

it("leaves a request answered after it was read alone", async () => {
  m.fake = world([request(1)]);
  const select = m.fake.db.select;
  // the request is answered between the scan and the claim
  m.fake.db.select = (fields?: any) => {
    const query = select(fields);
    const from = query.from;
    query.from = (table: any) => {
      const chain = from(table);
      const limit = chain.limit;
      chain.limit = async (n: number) => {
        const rows = await limit(n);
        m.fake.tables.reschedule_requests[0].status = "accepted";
        return rows;
      };
      return chain;
    };
    return query;
  };
  expect(await expireMoveRequests(NOW)).toEqual({ expired: 0, failed: 0 });
  expect(statuses()).toEqual({ 1: "accepted" });
  expect(m.fake.tables.messages).toHaveLength(0);
});

it("keeps going past one that fails, and tries it again next run", async () => {
  m.fake = world([request(1), request(2)]);
  m.failFor = 1;
  expect(await expireMoveRequests(NOW)).toEqual({ expired: 1, failed: 1 });
  // the failed one was rolled back with its message
  expect(statuses()).toEqual({ 1: "pending", 2: "expired" });
  expect(m.fake.tables.messages).toHaveLength(1);
  m.failFor = null;
  expect(await expireMoveRequests(NOW)).toEqual({ expired: 1, failed: 0 });
  expect(statuses()).toEqual({ 1: "expired", 2: "expired" });
});

it("reads at most one batch a run", async () => {
  m.fake = world(
    Array.from({ length: MOVE_EXPIRY_BATCH + 3 }, (_, i) => request(i + 1))
  );
  expect((await expireMoveRequests(NOW)).expired).toBe(MOVE_EXPIRY_BATCH);
  expect((await expireMoveRequests(NOW)).expired).toBe(3);
});

it("is a five-minute scheduler step", async () => {
  m.fake = world([request(1)]);
  expect(expireMoveRequestsStep).toMatchObject({
    name: "expire move requests",
    everyMinutes: 5,
  });
  await expireMoveRequestsStep.run(NOW);
  expect(statuses()).toEqual({ 1: "expired" });
});
