import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  test: vi.fn().mockResolvedValue({ success: true, results: [] }),
  native: false,
  state: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => mocks.native },
}));
vi.mock("@/lib/onesignal", () => ({
  nativePushState: mocks.state,
  enableNativePush: mocks.enable,
  disableNativePush: mocks.disable,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    push: {
      subscribe: { useMutation: () => ({}) },
      unsubscribe: { useMutation: () => ({}) },
      test: {
        useMutation: () => ({ mutateAsync: mocks.test, isPending: false }),
      },
      getPublicKey: { useQuery: () => ({}) },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u" } }),
}));
vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => null,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { toast } from "sonner";
import { useWebPush } from "./useWebPush";

describe("useWebPush.sendTestPush", () => {
  it("never names another person: the server only pushes to the caller", async () => {
    const { result } = renderHook(() => useWebPush());
    await act(async () => {
      await result.current.sendTestPush({
        title: "Reminder",
        body: "See you tomorrow",
        // A stale caller passing a client id must not reach the server.
        ...({ targetUserId: "client-1" } as object),
      });
    });
    expect(mocks.test).toHaveBeenCalledWith({
      title: "Reminder",
      body: "See you tomorrow",
    });
  });
});

describe("useWebPush in the iPhone and Android apps", () => {
  const off = { available: true, permission: false, registered: false };
  const on = { available: true, permission: true, registered: true };
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.native = true;
    mocks.state.mockResolvedValue(off);
  });
  afterEach(() => {
    mocks.native = false;
  });
  const start = async () => {
    const view = renderHook(() => useWebPush());
    await waitFor(() => expect(view.result.current.status).not.toBe("loading"));
    return view.result;
  };

  it("is on only when this device is signed up", async () => {
    mocks.state.mockResolvedValue(on);
    const result = await start();
    expect(result.current.status).toBe("granted");
    expect(result.current.subscription).toBeTruthy();
  });

  it("turns on, and says so, once the device is signed up", async () => {
    const result = await start();
    expect(result.current.subscription).toBeNull();
    mocks.enable.mockResolvedValue(on);
    await act(() => result.current.subscribe());
    expect(result.current.subscription).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith("Notifications enabled!");
  });

  it("does not claim to be on while the device is not signed up", async () => {
    const result = await start();
    mocks.enable.mockResolvedValue({ ...on, registered: false });
    await act(() => result.current.subscribe());
    expect(result.current.subscription).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalled();
  });

  it("turns off on this device, and does not claim to when it did not", async () => {
    mocks.state.mockResolvedValue(on);
    const result = await start();
    mocks.disable.mockResolvedValue(on);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await act(() => result.current.turnOff());
    expect(toast.error).toHaveBeenCalled();
    log.mockRestore();
    mocks.disable.mockResolvedValue({ ...on, registered: false });
    await act(() => result.current.turnOff());
    expect(result.current.subscription).toBeNull();
    expect(toast.success).toHaveBeenCalledWith(
      "Notifications are off on this device."
    );
  });

  it("reads the phone's settings again when the app comes back", async () => {
    const result = await start();
    mocks.enable.mockResolvedValue(off);
    await act(() => result.current.subscribe());
    expect(result.current.status).toBe("denied");
    mocks.state.mockResolvedValue(on);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(result.current.status).toBe("granted"));
  });

  it("is unavailable when OneSignal is not set up", async () => {
    mocks.state.mockResolvedValue({ ...off, available: false });
    expect((await start()).current.status).toBe("unsupported");
  });
});

describe("useWebPush: what people read when it fails", () => {
  it("keeps the technical reason for the log", async () => {
    vi.clearAllMocks();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.test.mockRejectedValueOnce(new Error("Received unexpected response code 403"));
    const { result } = renderHook(() => useWebPush());
    await act(async () => {
      await result.current.sendTestPush({ title: "a", body: "b" }).catch(() => {});
    });
    expect(toast.error).toHaveBeenCalledWith(
      "The test could not be sent. Try again in a few minutes."
    );
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
