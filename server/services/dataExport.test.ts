// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  checkInsAsked: [] as unknown[],
}));
vi.mock("./core", async () => {
  const { MySqlDialect } = await import("drizzle-orm/mysql-core");
  const dialect = new MySqlDialect();
  const none = { findFirst: async () => undefined, findMany: async () => [] };
  return {
    getDb: async () => ({
      query: {
        users: {
          findFirst: async () => ({ id: "sam", name: "Sam", password: "x" }),
        },
        artistSettings: none,
        appointments: none,
        conversations: none,
        messages: none,
        aftercareCheckins: {
          findMany: async (q: { where: any; limit: number }) => {
            const { sql, params } = dialect.sqlToQuery(q.where);
            m.checkInsAsked.push({ sql, params });
            return [
              {
                id: 1,
                appointmentId: 501,
                clientId: "sam",
                artistId: "kai",
                day: 2,
                state: "red",
                note: "a little warm",
                createdAt: "2026-12-11 21:00:00",
                updatedAt: "2026-12-11 21:00:00",
              },
            ];
          },
        },
      },
    }),
  };
});

import { exportAccountData, withoutSecrets } from "./dataExport";

describe("account data export", () => {
  it("never includes credentials or provider secrets", () => {
    expect(
      withoutSecrets({
        name: "Rory",
        password: "hash",
        googleCalendarToken: "{}",
        resetPasswordToken: "x",
        bsb: "123-456",
        accountNumber: "1234",
        businessName: "Vale Tattoo",
      })
    ).toEqual({ name: "Rory", businessName: "Vale Tattoo" });
  });

  it("includes the aftercare check-ins the person made as a client", async () => {
    const data = await exportAccountData("sam");
    expect(data.profile).toEqual({ id: "sam", name: "Sam" });
    expect(data.aftercareCheckIns).toEqual([
      expect.objectContaining({
        appointmentId: 501,
        day: 2,
        state: "red",
        note: "a little warm",
      }),
    ]);
    expect(m.checkInsAsked).toEqual([
      { sql: "`aftercare_checkins`.`clientId` = ?", params: ["sam"] },
    ]);
  });
});
