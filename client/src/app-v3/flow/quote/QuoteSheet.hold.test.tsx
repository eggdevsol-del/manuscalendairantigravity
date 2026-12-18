import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ settings: {} as any, plans: [] as any[] }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    artistSettings: { get: { useQuery: () => ({ data: m.settings }) } },
    sessionPlans: {
      getByConversation: { useQuery: () => ({ data: m.plans }) },
    },
  },
}));
import { QuoteTime, useQuoteSend } from "./QuoteSheet";

function Probe() {
  const send = useQuoteSend();
  return <output aria-label="send">{JSON.stringify(send)}</output>;
}

describe("the Quote sheet's hold and replace", () => {
  it("says dates are held for the artist's hours, and replaces nothing unless asked", () => {
    m.settings = { quoteHoldHours: 48 };
    // a quote already waiting in the conversation is not replaced by a new one without the artist
    // choosing to update it: its held dates stay taken, as the server treats them
    m.plans = [
      { id: 3, status: "pending" },
      { id: 8, status: "pending" },
      { id: 9, status: "withdrawn" },
    ];
    render(
      <QuoteTime conversationId={12}>
        <Probe />
      </QuoteTime>
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      "Dates are held for 48 hours"
    );
    expect(JSON.parse(screen.getByLabelText("send").textContent!)).toEqual({
      excludePlanId: null,
      replacesPlanId: null,
      holdHours: 48,
    });
  });

  it("says nothing about holding while the artist holds no dates, and takes the quote the artist chose to update", () => {
    m.settings = { quoteHoldHours: null };
    m.plans = [{ id: 8, status: "pending" }];
    render(
      <QuoteTime conversationId={12} replacesPlanId={3}>
        <Probe />
      </QuoteTime>
    );
    expect(screen.queryByRole("note")).toBeNull();
    expect(JSON.parse(screen.getByLabelText("send").textContent!)).toEqual({
      excludePlanId: 3,
      replacesPlanId: 3,
      holdHours: null,
    });
  });
});
