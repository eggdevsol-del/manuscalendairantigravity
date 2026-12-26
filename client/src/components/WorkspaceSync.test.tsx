import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  auth: {} as Record<string, unknown>,
  sync: vi.fn(),
  post: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => m.auth }));
vi.mock("@/lib/webAlerts", () => ({ syncAlerts: m.sync }));
vi.mock("@/lib/workspaceSync", () => ({ invalidateWorkspace: vi.fn() }));
vi.mock("./AlertsPrompt", () => ({ AlertsNotice: () => null }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    system: { workspaceRevision: { useQuery: () => ({}) } },
    push: { subscribe: { useMutation: () => ({ mutateAsync: vi.fn() }) } },
  },
}));
import { WorkspaceSync } from "./WorkspaceSync";

const show = (auth: object) => {
  m.auth = { user: null, isSessionChecked: true, error: null, ...auth };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkspaceSync />
    </QueryClientProvider>
  );
};
beforeEach(() => {
  vi.clearAllMocks();
  m.sync.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      ready: Promise.resolve({ active: { postMessage: m.post } }),
    }),
  });
});
afterEach(() => {
  cleanup();
  delete (navigator as any).serviceWorker;
});

describe("who this browser's alerts are for", () => {
  it("is the person signed in, whose alerts are then kept up", async () => {
    show({ user: { id: "ana", role: "merchant" } });
    await waitFor(() => expect(m.sync).toHaveBeenCalled());
    expect(m.sync.mock.calls[0][0].userId).toBe("ana");
    expect(m.post).toHaveBeenCalledWith({
      type: "NOTIFICATION_OWNER",
      userId: "ana",
    });
  });

  it("is nobody once the server says signed out", async () => {
    show({ error: { data: { code: "UNAUTHORIZED" } } });
    await waitFor(() =>
      expect(m.post).toHaveBeenCalledWith({
        type: "NOTIFICATION_OWNER",
        userId: "",
      })
    );
  });

  it("does not change when Tattoi opens without a connection", async () => {
    show({ error: new Error("Failed to fetch") });
    await new Promise(done => setTimeout(done, 20));
    expect(m.post).not.toHaveBeenCalled();
  });
});
