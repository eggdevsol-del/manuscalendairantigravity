import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  openings: undefined as unknown,
  inputs: [] as { input: unknown; options: any }[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return (input: unknown, options: any) => {
            if (name === "booking.publicOpenings") {
              m.inputs.push({ input, options });
              return {
                data: options?.enabled === false ? undefined : m.openings,
              };
            }
            return { data: undefined };
          };
        if (key === "useMutation")
          return () => ({ mutateAsync: vi.fn(), isPending: false });
        if (key === "useUtils") return () => node([]);
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});

import { ArtistPage, type PublicArtistProfile } from "./ArtistPage";

const artist: PublicArtistProfile = {
  id: "artist-mia",
  displayName: "Mia Rossi",
  avatar: null,
  slug: "mia-rossi",
  city: null,
  bio: null,
  showCity: false,
  bookingEnabled: true,
  services: [
    { name: "Fine-line piece", description: "One sitting." },
    { name: "Flash", description: "" },
  ],
  keywords: [],
  portfolio: [],
};
function mount(profile: PublicArtistProfile = artist) {
  const location = memoryLocation({ path: "/mia-rossi" });
  render(
    <Router hook={location.hook}>
      <ArtistPage artist={profile} viewer={null} slug="mia-rossi" />
    </Router>
  );
}

beforeEach(() => {
  m.openings = undefined;
  m.inputs = [];
});

describe("the public page's next openings", () => {
  it("shows a service's next opening on the artist's clock only when the server sends one", () => {
    m.openings = {
      timeZone: "Australia/Brisbane",
      services: [
        {
          serviceName: "Fine-line piece",
          minutes: 120,
          // Tuesday 2 March 2027, 9 am in Brisbane
          nextOpening: "2027-03-01T23:00:00.000Z",
        },
        { serviceName: "Flash", minutes: 60, nextOpening: null },
      ],
    };
    mount();
    expect(m.inputs[0].input).toEqual({ slug: "mia-rossi" });
    expect(
      screen.getByText(/Next opening Tue 2 Mar, 9:00 am/)
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Next opening/)).toHaveLength(1);
    expect(
      screen.getByRole("button", {
        name: "Request Fine-line piece, priced by quote, next opening Tue 2 Mar, 9:00 am",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Openings are a guide and are not held until your deposit is paid/
      )
    ).toBeInTheDocument();
  });

  it("shows no dates at all when the artist keeps their openings private", () => {
    m.openings = null;
    mount();
    expect(screen.queryByText(/Next opening/)).toBeNull();
    expect(screen.queryByText(/Openings are a guide/)).toBeNull();
    expect(screen.getAllByText("By quote")).toHaveLength(2);
  });

  it("does not ask for openings while bookings are paused", () => {
    m.openings = {
      timeZone: "Australia/Brisbane",
      services: [
        {
          serviceName: "Fine-line piece",
          minutes: 120,
          nextOpening: "2027-03-01T23:00:00.000Z",
        },
      ],
    };
    mount({ ...artist, bookingEnabled: false });
    expect(m.inputs[0].options.enabled).toBe(false);
    expect(screen.queryByText(/Next opening/)).toBeNull();
  });
});
