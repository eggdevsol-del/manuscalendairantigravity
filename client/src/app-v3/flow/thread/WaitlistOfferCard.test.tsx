import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rows: [] as unknown[],
  accepted: [] as unknown[],
  listAsked: [] as unknown[],
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    waitlist: {
      list: {
        useQuery: (_: unknown, opts?: { enabled?: boolean }) => {
          m.listAsked.push(opts?.enabled);
          return { data: opts?.enabled === false ? undefined : m.rows };
        },
      },
      accept: {
        useMutation: (opts?: { onSuccess?: () => void }) => ({
          isPending: false,
          error: null,
          mutate: (input: unknown) => {
            m.accepted.push(input);
            opts?.onSuccess?.();
          },
        }),
      },
    },
  },
}));
vi.mock("../../pages/Checkout", () => ({ BalanceCheckoutSheet: () => null }));

import { MovedLine, WaitlistOfferCard } from "./Cards";
import { kindOf, offerLineKind } from "./messageKind";

const meta = (over: Record<string, unknown> = {}) => ({
  type: "waitlist_offer",
  entryId: 45,
  offerGroupId: "g1",
  startsAt: "2099-09-10T00:00:00.000Z",
  durationMinutes: 150,
  estimateCents: 30000,
  depositCents: 7500,
  expiresAt: "2099-09-09T12:00:00.000Z",
  ...over,
});
const row = (over: Record<string, unknown> = {}) => ({
  id: 45,
  status: "offered",
  expired: false,
  ...over,
});

beforeEach(() => {
  m.rows = [];
  m.accepted = [];
  m.listAsked = [];
});

describe("what an offer message is", () => {
  const offerLine = {
    messageType: "system",
    content: "A time has opened up",
    metadata: JSON.stringify(meta()),
  };
  const slotLine = {
    messageType: "system",
    content: "A last-minute time",
    metadata: JSON.stringify(meta({ source: "slot_offer" })),
  };
  const movedLine = {
    messageType: "system",
    content: "Ana took the earlier time",
    metadata: JSON.stringify({ type: "waitlist_moved", appointmentId: 50 }),
  };

  it("reads the server's offer and move lines as their own cards", () => {
    expect(offerLineKind(offerLine)).toEqual({
      kind: "waitoffer",
      entryId: 45,
      slot: false,
    });
    expect(offerLineKind(slotLine)).toEqual({
      kind: "waitoffer",
      entryId: 45,
      slot: true,
    });
    expect(offerLineKind(movedLine)).toEqual({
      kind: "moved",
      appointmentId: 50,
    });
  });

  it("keeps them pills in the thread until it renders those cards, never a bare bubble", () => {
    for (const line of [offerLine, slotLine, movedLine])
      expect(kindOf(line)).toEqual({ kind: "pill" });
  });

  it("never trusts the metadata of a message a person wrote", () => {
    const written = {
      messageType: "text",
      content: "hi",
      metadata: JSON.stringify(meta()),
    };
    expect(kindOf(written)).toEqual({ kind: "text" });
    expect(offerLineKind(written)).toBeNull();
  });
});

describe("an offer card in the thread", () => {
  it("lets the client take an open offer as a new booking", () => {
    m.rows = [row()];
    const onChange = vi.fn();
    render(
      <WaitlistOfferCard metadata={meta()} side="client" onChange={onChange} />
    );
    expect(
      screen.getByText("An earlier time", { selector: ".tf-over" })
    ).toBeTruthy();
    expect(screen.getByText("2 h 30 min")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Take it, review the deposit" })
    );
    expect(screen.getByText("Open until")).toBeTruthy();
    expect(m.accepted).toEqual([{ id: 45 }]);
    expect(onChange).toHaveBeenCalled();
  });

  it.each([
    ["Australia/Sydney", "Thu 10 Sept, 10:00 am", "Sydney"],
    ["Australia/Perth", "Thu 10 Sept, 8:00 am", "Perth"],
    ["Pacific/Auckland", "Thu 10 Sept, 12:00 pm", "Auckland"],
  ])(
    "says the offered time on the artist's clock in %s",
    (timeZone, words, place) => {
      m.rows = [row()];
      render(
        <WaitlistOfferCard
          metadata={meta({ timeZone })}
          side="client"
          onChange={() => {}}
        />
      );
      expect(document.body.textContent).toContain(words);
      const elsewhere =
        Intl.DateTimeFormat().resolvedOptions().timeZone !== timeZone;
      expect(!!screen.queryByText(`Times are in ${place} time.`)).toBe(
        elsewhere
      );
    }
  );

  it("shows a last-minute price against the usual one", () => {
    m.rows = [row()];
    render(
      <WaitlistOfferCard
        metadata={meta({ source: "slot_offer", listEstimateCents: 40000 })}
        side="client"
        onChange={() => {}}
      />
    );
    expect(
      screen.getByRole("group", { name: "A last-minute time" }).textContent ??
        ""
    ).toMatch(/A\$300\.00, usually A\$400\.00/);
  });

  it.each([
    [
      { sharedOffer: false, keptUntil: "2099-09-09T12:00:00.000Z" },
      /This time is kept for you until Wed 9 Sept/,
    ],
    [
      { sharedOffer: true, keptUntil: null },
      /Others were offered this time too\. The first deposit paid books it\./,
    ],
    [
      { sharedOffer: false, keptUntil: null },
      /^The first deposit paid books it\.$/,
    ],
  ])("says how firmly the time is theirs: %j", (over, words) => {
    m.rows = [row(over)];
    render(
      <WaitlistOfferCard metadata={meta()} side="client" onChange={() => {}} />
    );
    expect(screen.getByText(words)).toBeTruthy();
  });

  it("says when the offer was taken, moved a booking, or closed", () => {
    m.rows = [row({ status: "accepted" })];
    const { unmount } = render(
      <WaitlistOfferCard metadata={meta()} side="client" onChange={() => {}} />
    );
    expect(screen.getByText(/Pay the deposit in the quote below/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    m.rows = [row({ status: "accepted", movedAppointmentId: 50 })];
    const second = render(
      <WaitlistOfferCard metadata={meta()} side="client" onChange={() => {}} />
    );
    expect(screen.getByText("Your booking moved to this time")).toBeTruthy();
    // no longer open to take, so no "Open until"
    expect(screen.queryByText("Open until")).toBeNull();
    // the moved booking keeps its own deposit
    expect(screen.queryByText("Deposit to book it")).toBeNull();
    second.unmount();
    m.rows = [row({ status: "cancelled" })];
    render(
      <WaitlistOfferCard metadata={meta()} side="client" onChange={() => {}} />
    );
    expect(screen.getByText("This offer has closed")).toBeTruthy();
  });

  it("shows the artist what was sent, without asking for the client's list", () => {
    render(
      <WaitlistOfferCard metadata={meta()} side="artist" onChange={() => {}} />
    );
    expect(m.listAsked).toEqual([false]);
    expect(screen.getByText("Sent")).toBeTruthy();
    expect(screen.getByText("Open until")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the moved notice", () => {
  it("links to the booking that moved", () => {
    render(
      <MovedLine
        text="Ana took the earlier time; their booking moved."
        metadata={{ type: "waitlist_moved", appointmentId: 50 }}
        conversationId={100}
      />
    );
    expect(
      screen.getByRole("note", { name: "Booking moved" }).textContent
    ).toMatch(/Ana took the earlier time/);
    expect(
      screen
        .getByRole("link", { name: "Open the moved booking" })
        .getAttribute("href")
    ).toBe("/projects/100?session=50");
  });
});
