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

import { RequestSheet, finalRefusal, type RequestArtist } from "./RequestSheet";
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
  dropDraft("mia-rossi");
});

const refused = (code: string, message: string) =>
  Object.assign(new Error(message), { data: { code } });

describe("refusals that sending again cannot change", () => {
  it("says the booking page could not be found, without inviting another send", async () => {
    m.submit.mockRejectedValue(
      refused("NOT_FOUND", "This booking page could not be found.")
    );
    mount();
    fillSignedOut();
    fireEvent.click(send());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "This booking page could not be found. Your details are still here. Check the link with Mia, or ask them how to book."
    );
    expect(alert).not.toHaveTextContent(/sending again/);
    expect(field("Name")).toHaveValue("Jo Bloggs");
  });

  it("says the artist is not taking requests, in the server's words", async () => {
    m.submit.mockRejectedValue(
      refused("CONFLICT", "This artist is not available for booking requests.")
    );
    mount();
    fillSignedOut();
    fireEvent.click(send());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This artist is not available for booking requests. Your details are still here. Check the link with Mia"
    );
  });

  it("still invites another send after a passing fault", async () => {
    m.submit.mockRejectedValue(
      refused(
        "INTERNAL_SERVER_ERROR",
        "Something couldn’t be saved or loaded. Please try again."
      )
    );
    mount();
    fillSignedOut();
    fireEvent.click(send());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /sending again will not make a second request/
    );
  });

  it("knows which refusals are final", () => {
    expect(finalRefusal(refused("NOT_FOUND", "NOT_FOUND"))).toBe(
      "This booking page could not be found."
    );
    expect(
      finalRefusal(refused("CONFLICT", "A request is already on its way."))
    ).toBeNull();
    expect(finalRefusal(new Error("offline"))).toBeNull();
    expect(finalRefusal(null)).toBeNull();
  });
});
