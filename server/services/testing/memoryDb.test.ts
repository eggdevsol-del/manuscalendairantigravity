// @vitest-environment node
import { it, expect } from "vitest";
import { and, asc, eq, inArray, isNull, lte, ne, or } from "drizzle-orm";
import * as s from "../../../drizzle/schema";
import { memoryDb } from "./memoryDb";
it("runs conditions", async () => {
  const m = memoryDb({
    waitlist_entries: [
      {
        id: 2,
        artistId: "a",
        status: "offered",
        offerGroupId: "g",
        expiresAt: "2026-01-01 00:00:00",
      },
      { id: 1, artistId: "a", status: "waiting", offerGroupId: null },
      { id: 3, artistId: "b", status: "offered", offerGroupId: null },
    ],
  });
  const rows = await m.db
    .select()
    .from(s.waitlistEntries)
    .where(
      and(
        eq(s.waitlistEntries.artistId, "a"),
        or(
          isNull(s.waitlistEntries.offerGroupId),
          ne(s.waitlistEntries.offerGroupId, "x")
        )
      )
    )
    .orderBy(asc(s.waitlistEntries.id))
    .for("update");
  expect(rows.map((r: any) => r.id)).toEqual([1, 2]);
  const r2 = await m.db
    .select({ id: s.waitlistEntries.id })
    .from(s.waitlistEntries)
    .where(
      and(
        inArray(s.waitlistEntries.id, [2, 3]),
        lte(s.waitlistEntries.expiresAt, "2026-02-01 00:00:00")
      )
    );
  expect(r2).toEqual([{ id: 2 }]);
  const [res] = await m.db.insert(s.sessionPlans).values({
    artistId: "a",
    clientId: "c",
    totalEstimateCents: 1,
    depositTotalCents: 1,
  });
  expect(res.insertId).toBe(1);
  expect(m.tables.sessionPlans[0].status).toBe("pending");
  const found = await m.db.query.sessionPlans.findFirst({
    where: eq(s.sessionPlans.id, 1),
    with: { items: true },
  });
  expect(found.items).toEqual([]);
  expect(m.locks).toEqual([
    "waitlist_entries:1:update",
    "waitlist_entries:2:update",
  ]);
});
