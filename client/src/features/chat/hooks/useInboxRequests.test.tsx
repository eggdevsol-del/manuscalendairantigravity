import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useInboxRequests } from "./useInboxRequests";

const mocks = vi.hoisted(() => ({
  role: "artist",
  leadsError: new Error("Could not load booking requests") as Error | null,
  leads: undefined as unknown,
  consultations: [] as unknown,
  refetchLeads: vi.fn(),
  refetchConsultations: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "user", role: mocks.role } }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    funnel: {
      getLeads: {
        useQuery: () => ({
          data: mocks.leads,
          isLoading: false,
          error: mocks.leadsError,
          refetch: mocks.refetchLeads,
        }),
      },
    },
    consultations: {
      list: {
        useQuery: () => ({
          data: mocks.consultations,
          isLoading: false,
          error: null,
          refetch: mocks.refetchConsultations,
        }),
      },
    },
  },
}));

beforeEach(() => {
  mocks.role = "artist";
  mocks.leadsError = new Error("Could not load booking requests");
  mocks.leads = undefined;
  mocks.consultations = [];
  vi.clearAllMocks();
});

describe("inbox request recovery", () => {
  it("exposes request failures and retries both request sources", async () => {
    const hook = renderHook(() => useInboxRequests());
    expect(hook.result.current.error).toBe(mocks.leadsError);
    await hook.result.current.refetch();
    expect(mocks.refetchLeads).toHaveBeenCalledOnce();
    expect(mocks.refetchConsultations).toHaveBeenCalledOnce();
  });

  it("does not force artist-only request queries when a client retries their inbox", async () => {
    mocks.role = "client";
    const hook = renderHook(() => useInboxRequests());
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.requestItems).toEqual([]);
    await hook.result.current.refetch();
    expect(mocks.refetchLeads).not.toHaveBeenCalled();
    expect(mocks.refetchConsultations).not.toHaveBeenCalled();
  });
});

describe("one request in both lists", () => {
  // the public form saves a lead and its consultation, each naming the other
  const formConsultation = {
    id: 7,
    leadId: 1,
    conversationId: 40,
    clientId: null,
    client: null,
    subject: "Booking request from Alex Taylor",
    description: "A fern",
    status: "pending",
    viewed: 0,
    createdAt: "2026-12-14 01:00:00",
  };
  const signedIn = {
    ...formConsultation,
    id: 1,
    leadId: null,
    conversationId: 41,
    clientId: "mia",
    client: { id: "mia", name: "Mia Lind" },
    createdAt: "2026-12-15 01:00:00",
  };
  const lead = {
    id: 1,
    status: "new",
    clientName: "Alex Taylor",
    consultationId: 7,
    createdAt: "2026-12-14 01:00:00",
  };
  const items = () =>
    renderHook(() => useInboxRequests()).result.current.requestItems.map(
      r => `${r.type} ${r.id}`
    );
  beforeEach(() => {
    mocks.leadsError = null;
  });

  it("is listed once, beside a signed-in client's", () => {
    mocks.leads = { leads: [lead] };
    mocks.consultations = [signedIn, formConsultation];
    expect(items()).toEqual(["consultation 1", "lead 1"]);
  });

  it("is listed once even when the lead does not name its consultation", () => {
    mocks.leads = { leads: [{ ...lead, consultationId: null }] };
    mocks.consultations = [formConsultation];
    expect(items()).toEqual(["lead 1"]);
  });

  it("does not come back as new once its lead was quoted or archived", () => {
    mocks.leads = { leads: [] };
    mocks.consultations = [formConsultation];
    expect(items()).toEqual([]);
  });

  it("still shows when the leads could not be read, and says some may be missing", () => {
    mocks.leadsError = new Error("offline");
    mocks.consultations = [formConsultation];
    const hook = renderHook(() => useInboxRequests());
    expect(hook.result.current.requestItems).toHaveLength(1);
    expect(hook.result.current.missing).toBe(true);
  });
});

describe("inbox request rows", () => {
  it("say the kind of project in sentence case, never the stored slug", () => {
    mocks.leadsError = null;
    mocks.leads = {
      leads: [{ id: 1, clientName: "Alex Taylor", projectType: "full-day" }],
    };
    const hook = renderHook(() => useInboxRequests());
    expect(hook.result.current.requestItems[0].subject).toBe("Full day");
  });
});

describe("a request the artist has looked at but not answered", () => {
  // conversations.markAsRead sets viewed on every request of the conversation; its status stays pending
  const opened = {
    id: 1,
    leadId: null,
    conversationId: 41,
    clientId: "mia",
    client: { id: "mia", name: "Mia Lind" },
    subject: "Booking request from Mia Lind",
    description: "\nDescription:\nA wren",
    status: "pending",
    viewed: 1,
    createdAt: "2026-12-15 01:00:00",
  };
  const items = (includeSeen?: boolean) =>
    renderHook(() =>
      useInboxRequests({ includeSeen })
    ).result.current.requestItems.map(r => `${r.type} ${r.id}`);
  beforeEach(() => {
    mocks.leadsError = null;
    mocks.leads = { leads: [] };
    mocks.consultations = [opened];
  });

  it("is still listed where every waiting request is asked for", () => {
    expect(items(true)).toEqual(["consultation 1"]);
    expect(items()).toEqual([]);
  });

  it("has been answered once a quote was sent after it", () => {
    mocks.consultations = [{ ...opened, quotedSince: true }];
    expect(items(true)).toEqual([]);
    mocks.consultations = [{ ...opened, quotedSince: false }];
    expect(items(true)).toEqual(["consultation 1"]);
  });

  it("follows its lead when it has one, even when the leads could not be read", () => {
    mocks.consultations = [{ ...opened, leadId: 5 }];
    expect(items(true)).toEqual([]);
    mocks.leads = undefined;
    mocks.leadsError = new Error("offline");
    expect(items(true)).toEqual([]);
  });
});
