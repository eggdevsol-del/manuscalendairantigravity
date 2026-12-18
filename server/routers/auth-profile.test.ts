// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("../_core/auth-router", () => ({
  authRouter: { _def: { procedures: {} } },
}));
vi.mock("../services/artistSetup", () => ({
  getArtistSetupProgress: vi.fn(),
}));
vi.mock("../db", () => ({ updateUserProfile: mocks.update }));
import { authRouter } from "./auth";

const row = {
  id: "user-a",
  name: "Sam Lee",
  email: "sam@example.com",
  password: "$2b$10$abcdefghijklmnopqrstuuvwxyzABCDEFGHIJKLMNOPQRSTUVWXY",
  role: "client",
  phone: "0400 000 000",
  instagramUsername: "samlee",
  hasCompletedOnboarding: 0,
};
const { password: _hash, ...profile } = row;

const caller = (
  user: Record<string, unknown> = { id: "user-a", role: "client" }
) => authRouter.createCaller({ user, req: {}, res: {} } as any);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.update.mockResolvedValue({ ...row });
});

describe("profile responses", () => {
  it("updateProfile returns the saved profile without the password hash", async () => {
    const result = await caller().updateProfile({ name: "Sam Lee" });
    expect(result).not.toHaveProperty("password");
    expect(result).toEqual(profile);
    expect(JSON.stringify(result)).not.toContain("$2b$");
    expect(mocks.update).toHaveBeenCalledWith("user-a", { name: "Sam Lee" });
  });

  it("setRole returns the saved profile without the password hash", async () => {
    const result = await caller({
      id: "user-a",
      role: "client",
      hasCompletedOnboarding: 0,
    }).setRole("artist");
    expect(result).not.toHaveProperty("password");
    expect(result).toEqual(profile);
    expect(mocks.update).toHaveBeenCalledWith("user-a", { role: "artist" });
  });

  it("linkInstagram returns the saved profile without the password hash", async () => {
    const result = await caller().linkInstagram({
      instagramUsername: "samlee",
    });
    expect(result).not.toHaveProperty("password");
    expect(result).toEqual(profile);
  });

  it("drops a null password key too, so no response names the field", async () => {
    mocks.update.mockResolvedValue({ ...row, password: null });
    expect(await caller().updateProfile({})).not.toHaveProperty("password");
  });

  it("answers null when the profile could not be read back", async () => {
    mocks.update.mockResolvedValue(undefined);
    expect(await caller().updateProfile({ name: "Sam" })).toBeNull();
    expect(await caller().setRole("client")).toBeNull();
    expect(await caller().linkInstagram({ instagramUsername: "x" })).toBeNull();
  });

  it("still refuses a role change after onboarding, without saving", async () => {
    await expect(
      caller({
        id: "user-a",
        role: "client",
        hasCompletedOnboarding: 1,
      }).setRole("artist")
    ).rejects.toThrow("Role cannot be changed after onboarding is complete");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("auth.me keeps leaving out the password hash", async () => {
    const result = await authRouter
      .createCaller({ user: { ...row }, req: {}, res: {} } as any)
      .me();
    expect(result).not.toHaveProperty("password");
    expect(result).toEqual(profile);
  });
});
