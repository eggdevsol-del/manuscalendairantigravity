// @vitest-environment node
import { drizzle } from "drizzle-orm/mysql-proxy";
import { expect, it, vi } from "vitest";

const asked = vi.hoisted(() => [] as { sql: string; params: unknown[] }[]);
vi.mock("./core", () => ({
  getDb: async () =>
    drizzle(async (sql, params) => {
      asked.push({ sql, params });
      return { rows: [["mia", "Mia Lind", null, "Perth", null, "client"]] };
    }),
  withDatabaseTransaction: vi.fn(),
}));
import { getConsultationPeople } from "./consultationService";

it("reads each person on a list of requests once, in one query, with public fields only", async () => {
  const people = await getConsultationPeople(["kai", "mia", "kai", null]);
  expect(asked).toHaveLength(1);
  expect(asked[0].params).toEqual(["kai", "mia"]);
  expect(asked[0].sql).not.toMatch(/email|password|signature|phone/);
  expect(people.get("mia")).toEqual({
    id: "mia",
    name: "Mia Lind",
    avatar: null,
    city: "Perth",
    bio: null,
    role: "client",
  });
  expect((await getConsultationPeople([null])).size).toBe(0);
  expect(asked).toHaveLength(1);
});
