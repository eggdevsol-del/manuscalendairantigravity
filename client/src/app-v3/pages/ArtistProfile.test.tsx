import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: {
      id: "mia",
      name: "Mia Rossi",
      role: "artist",
      email: "mia.login@example.com",
      phone: "0400 000 000",
      city: "Brisbane",
      bio: null,
      avatar: null,
    },
  }),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return () => ({
            data: name === "artistSettings.get" ? m.settings : [],
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          });
        if (key === "useMutation")
          return () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false });
        if (key === "useUtils") return () => node([]);
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});
vi.mock("../flow/settings", () => ({ BookingCard: () => null }));
globalThis.ResizeObserver ||= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

import ArtistProfile from "./ArtistProfile";

/** What artistSettings.get sends for the switches this page reads. */
const settings = (patch: Record<string, unknown> = {}) => ({
  displayName: "Mia Rossi",
  publicSlug: "mia-rossi",
  businessEmail: "studio@example.com",
  websiteUrl: null,
  showEmail: 1,
  showPhone: 0,
  showCity: 0,
  showWebsite: 0,
  funnelEnabled: 1,
  ...patch,
});
const HINT = /Add a business email in Business details to show one/;
function mount() {
  const { hook } = memoryLocation({ path: "/artist-profile" });
  render(
    <Router hook={hook}>
      <ArtistProfile />
    </Router>
  );
  return screen.getByLabelText("Your profile on a client’s phone");
}
beforeEach(() => {
  m.settings = settings();
});

describe("the artist's own profile preview", () => {
  it("shows the business email clients get, never the one used to sign in", () => {
    const phone = mount();
    expect(phone).toHaveTextContent("studio@example.com");
    expect(document.body).not.toHaveTextContent("mia.login@example.com");
    expect(screen.queryByRole("note")).toBeNull();
    fireEvent.click(screen.getByLabelText("Show email"));
    expect(phone).not.toHaveTextContent("studio@example.com");
  });

  it("says where to add a business email when there is none", () => {
    m.settings = settings({ businessEmail: null });
    const phone = mount();
    expect(phone).toHaveTextContent("No contact details shown");
    const note = screen.getByRole("note");
    expect(note).toHaveTextContent(HINT);
    expect(
      within(note).getByRole("link", { name: "Business details" })
    ).toHaveAttribute("href", "/settings?section=business");
    // with the email switched off there is nothing to add
    fireEvent.click(screen.getByLabelText("Show email"));
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it("has the button clients press on the real page", () => {
    const phone = mount();
    expect(phone).toHaveTextContent("Request a tattoo");
    expect(phone).not.toHaveTextContent("Message");
  });

  it("says bookings are paused when they are", () => {
    m.settings = settings({ funnelEnabled: 0 });
    expect(mount()).toHaveTextContent("Bookings are paused");
  });
});
