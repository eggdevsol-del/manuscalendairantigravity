// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ sendTestPush: vi.fn() }));
vi.mock("../services/pushService", () => ({ sendTestPush: m.sendTestPush }));
import { pushRouter } from "./push";

const caller = () =>
  pushRouter.createCaller({ user: { id: "u" }, req: {}, res: {} } as any);

beforeEach(() => m.sendTestPush.mockReset());

describe("push.test", () => {
  it("reports success for an app-only account", async () => {
    const results = [{ id: null, channel: "app", status: "sent" }];
    m.sendTestPush.mockResolvedValue({ success: true, results });
    expect(await caller().test({})).toEqual({ success: true, results });
  });
  it("tells a failed delivery apart from having no device", async () => {
    m.sendTestPush.mockResolvedValue({
      success: false,
      results: [{ id: 1, channel: "web", status: "failed" }],
    });
    expect(await caller().test({})).toMatchObject({
      success: false,
      message: expect.stringContaining("could not be delivered"),
    });
    m.sendTestPush.mockResolvedValue({ success: false, results: [] });
    expect(await caller().test({})).toMatchObject({
      success: false,
      message: expect.stringContaining("No device"),
    });
  });
});
