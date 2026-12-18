// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
const read = vi.hoisted(() => vi.fn());
vi.mock("../services/core", () => ({
  getDb: async () => ({
    query: {
      conversations: {
        findFirst: async () => ({
          id: 1,
          artistId: "artist",
          clientId: "client",
        }),
      },
    },
    select: read,
  }),
}));
import { lapsedRequestOf, projectsRouter } from "./projects";
import type { TrpcContext } from "../_core/context";
describe("project history authorization", () => {
  it("denies an unrelated account before reading payments or forms", async () => {
    const caller = projectsRouter.createCaller({
      user: { id: "outsider", role: "client" },
      req: {},
      res: {},
    } as TrpcContext);
    await expect(caller.summary({ conversationId: 1 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(read).not.toHaveBeenCalled();
  });
});
describe("lapsed payment links in the summary", () => {
  const now = new Date("2026-12-19T12:00:00Z");
  const row = (
    id: number,
    appointmentId: number,
    expiresAt: string | null
  ) => ({
    id,
    appointmentId,
    amountCents: id * 1000,
    expiresAt,
  });
  it("gives the newest pending link past its expiry, without its token", () => {
    const found = lapsedRequestOf(
      [
        row(1, 5, "2026-12-10 09:00:00"),
        row(3, 5, "2026-12-18 09:00:00"),
        row(4, 6, "2026-12-01 09:00:00"),
      ],
      5,
      now
    );
    expect(found).toEqual({
      id: 3,
      amountCents: 3000,
      expiresAt: "2026-12-18 09:00:00",
    });
    expect(found).not.toHaveProperty("token");
  });
  it("leaves out live links and links with no expiry", () => {
    expect(
      lapsedRequestOf(
        [row(1, 5, "2026-12-20 09:00:00"), row(2, 5, null)],
        5,
        now
      )
    ).toBeNull();
  });
});
