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
    birthday?: string | null;
  },
  submit: vi.fn(),
  consultation: vi.fn(),
  uploadPublic: vi.fn(),
  upload: vi.fn(),
  claim: vi.fn(),
  meInvalidate: vi.fn(),
  // what the sheet handed the Sent screen
  sent: null as null | Record<string, unknown>,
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
        auth: { me: { invalidate: m.meInvalidate } },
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
// The Sent screen has its own tests (and its own lane): here it only records what it was handed.
vi.mock("./RequestSent", () => ({
  RequestSent: ({ sent }: { sent: Record<string, unknown> }) => {
    m.sent = sent;
    return <p>Sent</p>;
  },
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

beforeEach(() => {
  m.user = null;
  m.submit.mockReset();
  m.consultation.mockReset();
  m.uploadPublic.mockReset();
  m.upload.mockReset();
  m.meInvalidate.mockReset();
  m.sent = null;
  dropDraft("mia-rossi");
});

describe("the request, signed out", () => {
  it("says what is left and focuses the first missing field instead of sending", () => {
    mount();
    expect(
      screen.getByText(
        "5 things left: your idea, name, email, date of birth, terms"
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
    // the Sent screen gets the lead token and email, and never whether an account exists
    expect(m.sent).toEqual({
      idea: "A fine-line fern behind my ear",
      size: "Medium (10-20 cm)",
      when: "Flexible",
      photo: null,
      sender: "Jo",
      leadToken: "lead-token",
      email: "jo@example.com",
    });
  });

  it("tells the Sent screen when the server cannot send email", async () => {
    m.submit.mockResolvedValue({
      success: true,
      leadId: 1,
      conversationId: 2,
      leadToken: "lead-token",
      emailAvailable: false,
    });
    mount();
    fillSignedOut();
    fireEvent.click(send());
    expect(await screen.findByText("Sent")).toBeInTheDocument();
    expect(m.sent).toMatchObject({ emailOff: true });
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
    expect(screen.getByText("2 of 10")).toBeInTheDocument();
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
    // an older server that still answers existingUser is not read
    expect(m.sent).not.toHaveProperty("existingUser");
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

  it("takes up to 10 photos across inspiration and where it goes, and sends those as the placement grid", async () => {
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
    });
    mount();
    expect(
      screen.getByText(/^Up to 10 photos, ideas and where it goes together/)
    ).toBeInTheDocument();
    const files = (name: string, k: number) =>
      Array.from(
        { length: k },
        (_, i) => new File(["x"], `${name}${i}.jpg`, { type: "image/jpeg" })
      );
    fireEvent.change(field("Add inspiration photos"), {
      target: { files: files("idea", 6) },
    });
    expect(screen.getByText("6 of 10")).toBeInTheDocument();
    fireEvent.change(field("Add photos of where it goes"), {
      target: { files: files("arm", 6) },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "10 photos is the most a request can carry, so 2 were left out."
    );
    expect(screen.getByText("10 of 10")).toBeInTheDocument();
    const full = screen.getAllByLabelText(
      "You have added 10 photos, the most a request can carry"
    );
    expect(full).toHaveLength(2);
    for (const input of full) expect(input).toBeDisabled();
    fillSignedOut();
    fireEvent.click(send());
    await screen.findByText("Sent", undefined, { timeout: 30_000 });
    const input = m.submit.mock.calls[0][0];
    expect(input.referenceUrls).toHaveLength(6);
    expect(input.placementUrls).toEqual([
      "https://cdn/7.jpg",
      "https://cdn/8.jpg",
      "https://cdn/9.jpg",
      "https://cdn/10.jpg",
    ]);
  });

  it("gives room back when a photo is removed", () => {
    mount();
    fireEvent.change(field("Add inspiration photos"), {
      target: {
        files: Array.from(
          { length: 10 },
          (_, i) => new File(["x"], `i${i}.jpg`, { type: "image/jpeg" })
        ),
      },
    });
    expect(screen.getByText("10 of 10")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove Photo 1" }));
    expect(screen.getByText("9 of 10")).toBeInTheDocument();
    expect(field("Add photos of where it goes")).not.toBeDisabled();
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
  const sam = {
    id: "sam",
    name: "Sam Carter",
    email: "sam@example.com",
    avatar: null,
    role: "client",
    birthday: "1990-04-02 00:00:00",
  };

  it("needs only the idea and sends it for the account itself", async () => {
    m.user = { ...sam };
    m.consultation.mockResolvedValue({ id: 9, conversationId: 101 });
    mount({ prefill: { service: "Fine-line piece" } });
    expect(screen.getByText("Sending as you")).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByLabelText("Day of birth")).toBeNull();
    fireEvent.change(field(/^Your idea/), {
      target: { value: "Something small for my wrist" },
    });
    fireEvent.click(send());
    await screen.findByText("Sent");
    const input = m.consultation.mock.calls[0][0];
    expect(input).toMatchObject({
      artistId: "artist-mia",
      subject: "Booking request from Sam Carter",
      description: "Something small for my wrist",
      service: "Fine-line piece",
      style: "Not sure yet",
      size: "Medium (10-20 cm)",
      timeframe: "Flexible",
      acceptedTerms: true,
      referenceUrls: [],
    });
    expect(input).not.toHaveProperty("birthdate");
    expect(m.meInvalidate).not.toHaveBeenCalled();
    expect(m.sent).toMatchObject({ sender: "Sam", conversationId: 101 });
  });

  it("asks an account with no birthday for one, once, and sends it", async () => {
    m.user = { ...sam, birthday: null };
    m.consultation.mockResolvedValue({ id: 9, conversationId: 101 });
    mount();
    fireEvent.change(field(/^Your idea/), {
      target: { value: "Something small for my wrist" },
    });
    expect(screen.getByText("Add your date of birth")).toBeInTheDocument();
    fireEvent.click(send());
    expect(m.consultation).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field("Day of birth"));
    fireEvent.change(field("Day of birth"), { target: { value: "04" } });
    fireEvent.change(field("Month of birth"), { target: { value: "07" } });
    fireEvent.change(field("Year of birth"), { target: { value: "2015" } });
    expect(
      screen.getAllByText("You must be 18 or over to request a tattoo booking.")
        .length
    ).toBeGreaterThan(0);
    fireEvent.change(field("Year of birth"), { target: { value: "1995" } });
    expect(screen.getByText("18 or over, thank you")).toBeInTheDocument();
    fireEvent.click(send());
    await screen.findByText("Sent");
    expect(m.consultation.mock.calls[0][0]).toMatchObject({
      birthdate: "1995-07-04",
      acceptedTerms: true,
    });
    expect(m.meInvalidate).toHaveBeenCalledTimes(1);
  });

  it("uploads its photos and sends where it goes as its own list", async () => {
    m.user = { ...sam };
    let n = 0;
    m.upload.mockImplementation(async () => ({
      url: `https://cdn/${++n}.jpg`,
    }));
    m.consultation.mockResolvedValue({ id: 9, conversationId: 101 });
    mount();
    fireEvent.change(field(/^Your idea/), {
      target: { value: "Something small for my wrist" },
    });
    const file = (name: string) =>
      new File(["x"], name, { type: "image/jpeg" });
    fireEvent.change(field("Add inspiration photos"), {
      target: { files: [file("idea.jpg")] },
    });
    fireEvent.change(field("Add photos of where it goes"), {
      target: { files: [file("wrist.jpg")] },
    });
    fireEvent.click(send());
    await screen.findByText("Sent");
    expect(m.upload).toHaveBeenCalledTimes(2);
    expect(m.consultation.mock.calls[0][0]).toMatchObject({
      referenceUrls: ["https://cdn/1.jpg"],
      placementUrls: ["https://cdn/2.jpg"],
    });
  });

  it("shows a block refusal in the server's words, keeping the draft", async () => {
    m.user = { ...sam };
    m.consultation.mockRejectedValue(
      Object.assign(new Error("You can’t message this person."), {
        data: { code: "FORBIDDEN" },
      })
    );
    mount();
    fireEvent.change(field(/^Your idea/), {
      target: { value: "Something small for my wrist" },
    });
    fireEvent.click(send());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You can’t message this person."
    );
    expect(field(/^Your idea/)).toHaveValue("Something small for my wrist");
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
