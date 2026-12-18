import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  user: null as null | {
    id: string;
    name: string;
    email: string;
    avatar: null;
    role: string;
  },
  submit: vi.fn(),
  consultation: vi.fn(),
  openings: undefined as unknown,
  openingsInput: [] as unknown[],
  refetch: vi.fn(),
}));
vi.mock("@/lib/trpc", () => {
  const mutation = (fn: (input: unknown) => unknown) => () => ({
    mutateAsync: fn,
    isPending: false,
    error: null,
  });
  return {
    trpc: {
      funnel: {
        submitPublicBooking: { useMutation: mutation(i => m.submit(i)) },
        uploadPublicImage: { useMutation: mutation(vi.fn()) },
      },
      upload: { uploadImage: { useMutation: mutation(vi.fn()) } },
      consultations: {
        create: { useMutation: mutation(i => m.consultation(i)) },
      },
      auth: {
        claimLead: { useMutation: mutation(vi.fn()) },
        resendClaimLink: { useMutation: mutation(vi.fn()) },
      },
      booking: {
        publicOpenings: {
          useQuery: (input: unknown) => {
            m.openingsInput.push(input);
            return { data: m.openings, refetch: m.refetch };
          },
        },
      },
      useUtils: () => ({
        conversations: { invalidate: vi.fn() },
        consultations: { invalidate: vi.fn() },
        messages: { list: { invalidate: vi.fn() } },
      }),
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: m.user, loading: false }),
}));
vi.mock("@/lib/google-auth", () => ({ useGoogleAuthReady: () => false }));
vi.mock("@/components/auth/GoogleLoginButton", () => ({
  GoogleLoginButton: () => null,
}));

import {
  RequestSheet,
  finalRefusal,
  openingGone,
  type RequestArtist,
} from "./RequestSheet";
import { OPENING_GONE, REQUESTS_PAUSED, dropDraft } from "./request";

const artist: RequestArtist = {
  id: "artist-mia",
  displayName: "Mia Rossi",
  slug: "mia-rossi",
  bookingEnabled: true,
  services: [{ name: "Fine-line piece", description: "One sitting." }],
};
// Tuesday 2 March 2027, 9:00 and 9:30 am, and Tuesday 9 March, 9:00 am, in Brisbane
const STARTS = [
  "2027-03-01T23:00:00.000Z",
  "2027-03-01T23:30:00.000Z",
  "2027-03-08T23:00:00.000Z",
];
const shown = () => ({
  timeZone: "Australia/Brisbane",
  services: [
    { serviceName: "Fine-line piece", minutes: 120, nextOpening: STARTS[0] },
  ],
  starts: STARTS,
});

function mount(props: Partial<Parameters<typeof RequestSheet>[0]> = {}) {
  const location = memoryLocation({ path: "/book/mia-rossi" });
  return render(
    <Router hook={location.hook}>
      <RequestSheet open onClose={vi.fn()} artist={artist} {...props} />
    </Router>
  );
}
const field = (label: string | RegExp) => screen.getByLabelText(label);
const send = () => screen.getByRole("button", { name: /^Send to Mia/ });
function fillSignedOut() {
  fireEvent.change(field(/^Your idea/), {
    target: { value: "A fine-line fern behind my ear" },
  });
  fireEvent.change(field("Name"), { target: { value: "Jo Bloggs" } });
  fireEvent.change(field("Email"), { target: { value: "jo@example.com" } });
  fireEvent.change(field("Phone (optional)"), { target: { value: "0412 345 678" } });
  fireEvent.change(field("Day of birth"), { target: { value: "04" } });
  fireEvent.change(field("Month of birth"), { target: { value: "07" } });
  fireEvent.change(field("Year of birth"), { target: { value: "1995" } });
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: /Terms of Service and Privacy Policy/,
    })
  );
}
const refused = (code: string, message: string) =>
  Object.assign(new Error(message), { data: { code } });
const ok = {
  success: true,
  leadId: 5,
  conversationId: 6,
  leadToken: "lead-token",
};

beforeEach(() => {
  m.user = null;
  m.submit.mockReset();
  m.consultation.mockReset();
  m.refetch.mockReset();
  m.openings = shown();
  m.openingsInput = [];
  dropDraft("mia-rossi");
});

describe("picking a preferred time", () => {
  it("is offered only once a service is chosen, and asks for that service's openings", () => {
    mount();
    expect(screen.queryByText("Preferred time")).toBeNull();
    expect(m.openingsInput).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /^Service/ }));
    fireEvent.click(screen.getByRole("button", { name: "Fine-line piece" }));
    expect(m.openingsInput.at(-1)).toEqual({
      slug: "mia-rossi",
      serviceName: "Fine-line piece",
    });
    expect(
      screen.getByRole("button", { name: /Preferred time\s*Any time/ })
    ).toBeInTheDocument();
  });

  it("sends the picked opening with its service, as a preferred time", async () => {
    m.submit.mockResolvedValue(ok);
    mount({ prefill: { service: "Fine-line piece" } });
    fillSignedOut();
    fireEvent.click(screen.getByRole("button", { name: /^Preferred time/ }));
    expect(screen.getByText("Tue 2 Mar")).toBeInTheDocument();
    expect(screen.getByText("Tue 9 Mar")).toBeInTheDocument();
    expect(
      screen.getByText(/it holds nothing and there is no payment now/)
    ).toBeInTheDocument();
    const tuesday = screen.getByRole("group", { name: "Times on Tue 2 Mar" });
    fireEvent.click(
      Array.from(tuesday.querySelectorAll("button")).find(
        b => b.textContent === "9:30 am"
      )!
    );
    expect(
      screen.getByRole("button", {
        name: /Preferred time\s*Tue 2 Mar, 9:30 am/,
      })
    ).toBeInTheDocument();
    fireEvent.click(send());
    await screen.findByText("Sent");
    expect(m.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        requestedStart: STARTS[1],
        requestedService: "Fine-line piece",
      })
    );
  });

  it("sends no time when Any time is left, or when the artist does not show openings", async () => {
    m.submit.mockResolvedValue(ok);
    mount({ prefill: { service: "Fine-line piece" } });
    fillSignedOut();
    fireEvent.click(send());
    await screen.findByText("Sent");
    expect(m.submit.mock.calls[0][0]).not.toHaveProperty("requestedStart");

    m.openings = null;
    dropDraft("mia-rossi");
    mount({ prefill: { service: "Fine-line piece" } });
    expect(screen.queryByText("Preferred time")).toBeNull();
  });

  it("is not offered to a signed-in client, whose request goes to the artist's thread", () => {
    m.user = {
      id: "sam",
      name: "Sam Carter",
      email: "sam@example.com",
      avatar: null,
      role: "client",
    };
    mount({ prefill: { service: "Fine-line piece" } });
    expect(screen.queryByText("Preferred time")).toBeNull();
    expect(m.openingsInput).toEqual([]);
  });

  it("lets the time go and reads the openings again when it was taken meanwhile", async () => {
    m.submit.mockRejectedValue(refused("CONFLICT", OPENING_GONE));
    mount({ prefill: { service: "Fine-line piece" } });
    fillSignedOut();
    fireEvent.click(screen.getByRole("button", { name: /^Preferred time/ }));
    fireEvent.click(screen.getAllByRole("button", { name: "9:00 am" })[0]);
    fireEvent.click(send());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(OPENING_GONE);
    // not final: sending again is still offered
    expect(alert).toHaveTextContent(/sending again will not make a second/);
    await waitFor(() => expect(m.refetch).toHaveBeenCalled());
    expect(
      screen.getByRole("button", { name: /Preferred time\s*Any time/ })
    ).toBeInTheDocument();
    expect(field("Name")).toHaveValue("Jo Bloggs");
  });

  it("lets a picked time go once the openings no longer offer it", () => {
    const view = mount({ prefill: { service: "Fine-line piece" } });
    fireEvent.click(screen.getByRole("button", { name: /^Preferred time/ }));
    fireEvent.click(screen.getAllByRole("button", { name: "9:00 am" })[0]);
    m.openings = { ...shown(), starts: STARTS.slice(1) };
    view.rerender(
      <Router hook={memoryLocation({ path: "/book/mia-rossi" }).hook}>
        <RequestSheet open onClose={vi.fn()} artist={artist} />
      </Router>
    );
    expect(
      screen.getByRole("button", { name: /Preferred time\s*Any time/ })
    ).toBeInTheDocument();
  });
});

describe("a page paused while the request was open", () => {
  it("says the artist is not taking requests, without inviting another send", async () => {
    m.submit.mockRejectedValue(refused("CONFLICT", REQUESTS_PAUSED));
    mount();
    fillSignedOut();
    fireEvent.click(send());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "This artist isn't taking new requests right now. Your details are still here."
    );
    expect(alert).not.toHaveTextContent(/sending again/);
  });

  it("knows the paused and gone refusals by their words", () => {
    expect(finalRefusal(refused("CONFLICT", REQUESTS_PAUSED))).toBe(
      REQUESTS_PAUSED
    );
    expect(finalRefusal(refused("CONFLICT", OPENING_GONE))).toBeNull();
    expect(openingGone(refused("CONFLICT", OPENING_GONE))).toBe(true);
    expect(openingGone(refused("BAD_REQUEST", OPENING_GONE))).toBe(false);
    expect(openingGone(refused("CONFLICT", REQUESTS_PAUSED))).toBe(false);
  });
});
