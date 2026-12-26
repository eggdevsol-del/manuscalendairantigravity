// @vitest-environment node
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ db: null as any }));
vi.mock("./core", () => ({ getDb: async () => m.db }));
import { clearedPayload, clearFinishedEmails } from "./outboxCleanup";

const words = {
  to: "sam@example.com",
  subject: "S",
  body: "B",
  dedupeKey: "k",
  data: { refundId: "re_1" },
};

it("takes out the address and words and keeps what stops a second telling", () => {
  const kept = clearedPayload("email", JSON.stringify(words))!;
  expect(JSON.parse(kept)).toEqual({
    dedupeKey: "k",
    data: { refundId: "re_1" },
  });
  // refundNotice finds its refund by this exact text
  expect(kept).toContain('"refundId":"re_1"');
});
it("leaves rows of ids, pushes and catalogue jobs alone", () => {
  expect(clearedPayload("email", '{"dedupeKey":"k"}')).toBeNull();
  for (const type of [
    "push_message",
    "public_catalogue_import",
    "quote_ready_email",
  ])
    expect(clearedPayload(type, JSON.stringify(words))).toBeNull();
});
it("reads only finished rows more than a day old, a batch at a time", async () => {
  const updates: any[] = [];
  let where: any, limit: any;
  const chain: any = {
    from: () => chain,
    where: (w: any) => ((where = w), chain),
    orderBy: () => chain,
    limit: async (n: number) => {
      limit = n;
      return [
        { id: 1, eventType: "email", payloadJson: JSON.stringify(words) },
      ];
    },
  };
  m.db = {
    select: () => chain,
    update: () => ({
      set: (v: any) => ({ where: async () => void updates.push(v) }),
    }),
  };
  expect(await clearFinishedEmails()).toBe(1);
  expect(limit).toBe(200);
  expect(updates[0].payloadJson).not.toContain("@");
  const { sql, params } = new MySqlDialect().sqlToQuery(where);
  expect(sql).toContain("INTERVAL 1 DAY");
  expect(sql).toContain("`attemptCount` >= ?");
  expect(params).toEqual(["email", "merchant_store_live", "sent", "failed", 5]);
});
