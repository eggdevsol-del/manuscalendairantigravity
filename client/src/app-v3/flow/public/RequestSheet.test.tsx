import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
  uploadPublic: vi.fn(),
  upload: vi.fn(),
  claim: vi.fn(),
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
        uploadPublicImage: { useMutation: mutation(i => m.uploadPublic(i)) },
      },
      upload: { uploadImage: { useMutation: mutation(i => m.upload(i)) } },
      consultations: {
        create: { useMutation: mutation(i => m.consultation(i)) },
      },
      auth: { claimLead: { useMutation: mutation(i => m.claim(i)) } },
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

import { RequestSheet, type RequestArtist } from "./RequestSheet";
import { dropDraft } from "./request";

const artist: RequestArtist = {
  id: "artist-mia",
  displayName: "Mia Rossi",
  slug: "mia-rossi",
  bookingEnabled: true,
  services: [{ name: "Fine-line piece", description: "One sitting." }],
};

function mount(
  props: Partial<Parameters<typeof RequestSheet>[0]> = {},
  onClose = vi.fn()
) {
  const location = memoryLocation({ path: "/book/mia-rossi" });
  render(
    <Router hook={location.hook}>
      <RequestSheet open onClose={onClose} artist={artist} {...props} />
    </Router>
  );
  return onClose;
}
const field = (label: string | RegExp) => screen.getByLabelText(label);
const send = () => screen.getByRole("button", { name: /^Send to Mia/ });

function fillSignedOut() {
  fireEvent.change(field(/^Your idea/), {
    target: { value: "A fine-line fern behind my ear" },
  });
  fireEvent.change(field("Name"), { target: { value: "Jo Bloggs" } });
  fireEvent.change(field("Email"), { target: { value: "jo@example.com" } });
  fireEvent.change(field("Mobile"), { target: { value: "0412 345 678" } });
  fireEvent.change(field("Day of birth"), { target: { value: "04" } });
  fireEvent.change(field("Month of birth"), { target: { value: "07" } });
  fireEvent.change(field("Year of birth"), { target: { value: "1995" } });
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: /Terms of Service and Privacy Policy/,
    })
  );
}

beforeEach(() => {
  m.user = null;
  m.submit.mockReset();
  m.consultation.mockReset();
  m.uploadPublic.mockReset();
  m.upload.mockReset();
  dropDraft("mia-rossi");
});

describe("the request, signed out", () => {
  it("says what is left and focuses the first missing field instead of sending", () => {
    mount();
    expect(
      screen.getByText(
        "6 things left: your idea, name, email, mobile, date of birth, terms"
      )
    ).toBeInTheDocument();
    fireEvent.click(send());
    expect(m.submit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field(/^Your idea/));
  });

  it("sends the procedure's exact input once, even when Send is pressed twice", async () => {
    let finish: (v: unknown) => void = () => {};
    m.submit.mockReturnValue(new Promise(r => (finish = r)));
    mount();
    fillSignedOut();
    expect(
      screen.getByText("Ready to send. There is no payment now.")
    ).toBeInTheDocument();
    const button = send();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveTextContent("Sending…");
    await waitFor(() => expect(m.submit).toHaveBeenCalledTimes(1));
    expect(m.submit.mock.calls[0][0]).toMatchObject({
      artistSlug: "mia-rossi",
      firstName: "Jo",
      lastName: "Bloggs",
      email: "jo@example.com",
      phone: "0412345678",
      birthdate: "1995-07-04",
      acceptedTerms: true,
      styles: ["Not sure yet"],
      referenceUrls: [],
    });
    await act(async () =>
      finish({
        success: true,
        leadId: 1,
        conversationId: 2,
        leadToken: "lead-token",
        existingUser: false,
      })
    );
    expect(await screen.findByText("Sent")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", {
        name: "Create a password to follow your request",
      })
    ).toBeInTheDocument();
    expect(screen.getByText("What Mia sees")).toBeInTheDocument();
    // a calm Sent: the email once, the idea once, and no stamp over an idea-only card
    expect(screen.getAllByText("jo@example.com")).toHaveLength(1);
    expect(screen.getAllByText("A fine-line fern behind my ear")).toHaveLength(
      1
    );
    expect(screen.queryByText("New")).toBeNull();
    expect(screen.queryByText(/fixed price/)).toBeNull();
  });

  it("keeps everything and says why when the server refuses", async () => {
    m.submit.mockRejectedValue(
      new Error("You must be 18 or over to request a tattoo booking.")
    );
    mount();
    fillSignedOut();
    fireEvent.click(send());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You must be 18 or over to request a tattoo booking. Your details are still here"
    );
    expect(field("Name")).toHaveValue("Jo Bloggs");
  });

  it("uploads chosen photos at Send, one at a time, and sends their addresses", async () => {
    m.uploadPublic.mockResolvedValue({
      url: "https://cdn/1.jpg",
      success: true,
    });
    m.submit.mockResolvedValue({
      success: true,
      leadId: 1,
      conversationId: 2,
      leadToken: "t",
      existingUser: true,
    });
    mount({
      prefill: { work: { url: "https://cdn/work.jpg", alt: "Peony" } },
    });
    const file = new File(["x"], "fern.jpg", { type: "image/jpeg" });
    fireEvent.change(field("Add inspiration photos"), {
      target: { files: [file] },
    });
    expect(screen.getByText("2 inspiration")).toBeInTheDocument();
    fillSignedOut();
    fireEvent.click(send());
    await screen.findByText("Sent");
    expect(m.uploadPublic).toHaveBeenCalledTimes(1);
    expect(m.uploadPublic.mock.calls[0][0]).toMatchObject({
      filename: "fern.jpg",
      folder: "consultations",
    });
    expect(m.submit.mock.calls[0][0].referenceUrls).toEqual([
      "https://cdn/work.jpg",
      "https://cdn/1.jpg",
    ]);
    expect(m.submit.mock.calls[0][0].placementUrls).toBeUndefined();
    expect(
      screen.getByRole("heading", { name: "Sign in to follow your request" })
    ).toBeInTheDocument();
  });

  it("refuses files that are not photos", () => {
    mount();
    fireEvent.change(field("Add inspiration photos"), {
      target: {
        files: [new File(["x"], "a.pdf", { type: "application/pdf" })],
      },
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Choose photos only.");
  });

  it("takes 5 inspiration photos and 5 of where it goes, and sends those as the placement grid", async () => {
    let n = 0;
    m.uploadPublic.mockImplementation(async () => ({
      url: `https://cdn/${++n}.jpg`,
      success: true,
    }));
    m.submit.mockResolvedValue({
      success: true,
      leadId: 1,
      conversationId: 2,
      leadToken: "t",
      existingUser: false,
    });
    mount();
    const files = (name: string, k: number) =>
      Array.from(
        { length: k },
        (_, i) => new File(["x"], `${name}${i}.jpg`, { type: "image/jpeg" })
      );
    fireEvent.change(field("Add inspiration photos"), {
      target: { files: files("idea", 6) },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "5 inspiration photos is the most a request can carry, so 1 was left out."
    );
    fireEvent.change(field("Add photos of where it goes"), {
      target: { files: files("arm", 2) },
    });
    expect(
      screen.getByText("5 inspiration, 2 where it goes")
    ).toBeInTheDocument();
    expect(
      field("You have added 5 inspiration photos, the most a request can carry")
    ).toBeDisabled();
    fillSignedOut();
    fireEvent.click(send());
    await screen.findByText("Sent");
    const input = m.submit.mock.calls[0][0];
    expect(input.referenceUrls).toHaveLength(5);
    expect(input.placementUrls).toEqual([
      "https://cdn/6.jpg",
      "https://cdn/7.jpg",
    ]);
  });

  it("keeps focus on Send while sending, and after a refusal", async () => {
    let refuse: (e: Error) => void = () => {};
    m.submit.mockImplementation(
      () => new Promise((_, reject) => (refuse = reject))
    );
    mount();
    fillSignedOut();
    send().focus();
    fireEvent.click(send());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Sending…" })).toHaveAttribute(
        "aria-disabled",
        "true"
      )
    );
    const button = screen.getByRole("button", { name: "Sending…" });
    expect(button).not.toBeDisabled();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(m.submit).toHaveBeenCalledTimes(1);
    await act(async () => refuse(new Error("Try again in a minute.")));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(document.activeElement).toBe(send());
  });
});

describe("the request, signed in", () => {
  it("needs only the idea and sends it for the account itself", async () => {
    m.user = {
      id: "sam",
      name: "Sam Carter",
      email: "sam@example.com",
      avatar: null,
      role: "client",
    };
    m.consultation.mockResolvedValue({ id: 9, conversationId: 101 });
    mount({ prefill: { service: "Fine-line piece" } });
    expect(screen.getByText("Sending as you")).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).toBeNull();
    fireEvent.change(field(/^Your idea/), {
      target: { value: "Something small for my wrist" },
    });
    fireEvent.click(send());
    await screen.findByText("Sent");
    expect(m.consultation).toHaveBeenCalledWith(
      expect.objectContaining({
        artistId: "artist-mia",
        subject: "Booking request from Sam Carter",
        description:
          "Something small for my wrist\nRequested service: Fine-line piece\nSize: Medium (10-20 cm)\nTimeframe: Flexible",
        style: "Not sure yet",
      })
    );
    expect(
      screen.getByRole("link", { name: "Open your messages" })
    ).toHaveAttribute("href", "/chat/101");
  });
});

describe("when the artist has paused bookings", () => {
  it("says so and sends nothing", () => {
    const onClose = mount({ artist: { ...artist, bookingEnabled: false } });
    expect(screen.getByText("Bookings are paused")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to Mia’s page" }));
    expect(onClose).toHaveBeenCalled();
  });
});
