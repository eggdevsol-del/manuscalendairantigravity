import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rows: [] as any[],
  upsert: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("../db", () => ({
  getPolicies: async (artistId: string) =>
    m.rows.filter(r => r.artistId === artistId),
  getPolicyByType: async (artistId: string, type: string) =>
    m.rows.find(r => r.artistId === artistId && r.policyType === type),
  upsertPolicy: m.upsert,
  deletePolicy: m.remove,
}));
vi.mock("../services/policyService", () => ({
  getPolicyByType: async (artistId: string, type: string) =>
    m.rows.find(r => r.artistId === artistId && r.policyType === type),
}));
import { policiesRouter } from "./policies";

const as = (id: string, role: string) =>
  policiesRouter.createCaller({
    user: { id, role },
    req: { headers: {} },
    res: {},
  } as any);
const row = (over: object = {}) => ({
  id: 1,
  artistId: "mia",
  policyType: "cancellation",
  title: "Cancellation policy",
  content: "A week's notice, please.",
  enabled: 1,
  ...over,
});
const save = (over: object = {}) => ({
  policyType: "cancellation" as const,
  title: "Cancellation policy",
  content: "Two weeks' notice.",
  ...over,
});

beforeEach(() => {
  m.rows = [];
  m.upsert.mockReset().mockImplementation(async v => ({ id: 1, ...v }));
  m.remove.mockReset().mockResolvedValue(true);
});

describe("policies", () => {
  it("gives anyone the artist's words, or the standard line", async () => {
    expect(await as("", "").cancellation({ artistId: "mia" })).toEqual({
      text: "Deposits are non-refundable.",
      custom: false,
    });
    m.rows = [row()];
    expect(await as("", "").cancellation({ artistId: "mia" })).toEqual({
      text: "A week's notice, please.",
      custom: true,
    });
  });

  it("does not show anyone a policy the artist turned off", async () => {
    m.rows = [row({ enabled: 0 })];
    expect(
      await as("", "").getByType({
        artistId: "mia",
        policyType: "cancellation",
      })
    ).toBeNull();
  });

  it("saves only on the signed-in artist, whatever is sent", async () => {
    await as("mia", "artist").upsert({ ...save(), artistId: "jo" } as any);
    expect(m.upsert).toHaveBeenCalledWith({
      policyType: "cancellation",
      title: "Cancellation policy",
      content: "Two weeks' notice.",
      enabled: 1,
      artistId: "mia",
    });
    await expect(as("kai", "client").upsert(save())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("refuses blank and over-long words", async () => {
    for (const content of [" \n ", "a".repeat(1501)])
      await expect(
        as("mia", "artist").upsert(save({ content }))
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await as("mia", "artist").upsert(save({ content: "a".repeat(1500) }));
    expect(m.upsert).toHaveBeenCalledTimes(1);
  });

  it("removes a doubled row with the one asked for, and never another artist's", async () => {
    m.rows = [
      row(),
      row({ id: 2 }),
      row({ id: 3, policyType: "design" }),
      row({ id: 4, artistId: "jo" }),
    ];
    await as("mia", "artist").delete(1);
    expect(m.remove.mock.calls.map(c => c[0]).sort()).toEqual([1, 2]);
    await expect(as("mia", "artist").delete(4)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(m.remove).toHaveBeenCalledTimes(2);
  });
});
