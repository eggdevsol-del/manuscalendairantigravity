import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  user: {
    id: "client-1",
    name: "Jo Bloggs",
    role: "client",
    birthday: null as string | null,
  },
  page: undefined as unknown,
  error: null as unknown,
  contact: undefined as unknown,
  consultation: vi.fn(),
  refetch: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: m.user, loading: false }),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return () =>
            name === "feed.getPublicArtistProfile"
              ? {
                  data: m.page,
                  error: m.error,
                  isLoading: !m.page && !m.error,
                  refetch: m.refetch,
                }
              : name === "feed.getArtistPublicProfile"
                ? { data: m.contact }
                : { data: null };
        if (key === "useMutation")
          return () => ({
            mutateAsync:
              name === "consultations.create" ? m.consultation : vi.fn(),
            isPending: false,
          });
        if (key === "useUtils") return () => node([]);
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});

vi.mock("@/app-v3/components/ReportDialog", () => ({
  ReportDialog: () => null,
}));

import { dropDraft } from "@/app-v3/flow/public/request";
import DiscoverArtistPage from "./DiscoverArtistPage";

const page = (patch: Record<string, unknown> = {}) => ({
  id: "mia",
  displayName: "Mia Rossi",
  avatar: null,
  slug: "mia-rossi",
  city: null,
  bio: "Fine-line botanicals.",
  showCity: false,
  bookingEnabled: true,
  services: [],
  keywords: [],
  portfolio: [],
  ...patch,
});
function mount(slug: string | null = "mia-rossi") {
  const onClose = vi.fn();
  const location = memoryLocation({ path: "/discover", record: true });
  render(
    <Router hook={location.hook}>
      <DiscoverArtistPage
        artistId="mia"
        artistName="Mia Rossi"
        slug={slug}
        onClose={onClose}
      />
    </Router>
  );
  return { onClose, location };
}

beforeEach(() => {
  m.page = page();
  m.error = null;
  m.contact = undefined;
  m.user.birthday = null;
  m.consultation.mockReset();
  m.refetch.mockReset();
  dropDraft("mia-rossi");
});

describe("an artist's page opened from Discover", () => {
  it("asks an account with no date of birth for one, and sends it", async () => {
    m.consultation.mockResolvedValue({ id: 1, conversationId: 9 });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Request a tattoo" }));
    fireEvent.change(screen.getByLabelText(/^Your idea/), {
      target: { value: "A fine-line fern behind my ear" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Send to Mia/ }));
    expect(m.consultation).not.toHaveBeenCalled();
    for (const [label, value] of [
      ["Day of birth", "04"],
      ["Month of birth", "07"],
      ["Year of birth", "1995"],
    ])
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: /^Send to Mia/ }));
    await waitFor(() => expect(m.consultation).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(m.consultation.mock.calls[0][0])).toContain(
      "1995-07-04"
    );
  });

  it("shows the server's own reason when a request is refused", async () => {
    m.user.birthday = "1995-07-04";
    m.consultation.mockRejectedValue(
      Object.assign(new Error("You can’t message this person."), {
        data: { code: "FORBIDDEN" },
      })
    );
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Request a tattoo" }));
    fireEvent.change(screen.getByLabelText(/^Your idea/), {
      target: { value: "A fine-line fern behind my ear" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Send to Mia/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You can’t message this person."
    );
  });

  it("says bookings are paused and offers no request", () => {
    m.page = page({ bookingEnabled: false });
    mount();
    expect(screen.getByRole("status")).toHaveTextContent("Bookings are paused");
    expect(
      screen.getByRole("button", { name: "Bookings are paused" })
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Request a tattoo" })
    ).toBeNull();
  });

  it("goes back to Discover without leaving it, by the button or Escape", () => {
    const { onClose, location } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Discover" }));
    fireEvent.keyDown(
      screen.getByRole("region", { name: /Mia Rossi’s page/ }),
      {
        key: "Escape",
      }
    );
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(location.history).toEqual(["/discover"]);
  });

  it("stays on Discover when the artist has renamed their link", () => {
    m.page = page({ slug: "mia-tattoo", movedTo: "mia-tattoo" });
    const { location } = mount("mia-rossi");
    expect(screen.getByRole("heading", { name: "Mia Rossi" })).toBeVisible();
    expect(location.history).toEqual(["/discover"]);
  });

  it("keeps the contact details the artist shows, and only those", () => {
    m.contact = {
      email: "mia@example.com",
      phone: null,
      website: "miarossi.example",
    };
    mount();
    expect(screen.getByRole("link", { name: /Email/ })).toHaveAttribute(
      "href",
      "mailto:mia@example.com"
    );
    expect(screen.getByRole("link", { name: /Website/ })).toHaveAttribute(
      "href",
      "https://miarossi.example"
    );
    expect(screen.queryByRole("link", { name: /Phone/ })).toBeNull();
  });

  it("never links a website that is not a web address", () => {
    m.contact = { website: "javascript:alert(1)" };
    mount();
    expect(screen.queryByRole("link", { name: /Website/ })).toBeNull();
  });

  it("offers another try when the page does not load, and Back always works", () => {
    m.page = undefined;
    m.error = { data: { code: "INTERNAL_SERVER_ERROR" } };
    const { onClose } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(m.refetch).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discover" }));
    expect(onClose).toHaveBeenCalled();
  });
});
