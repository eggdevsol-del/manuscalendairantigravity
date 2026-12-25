import { describe, expect, it } from "vitest";
import { readBoard } from "./riverDays";

const NOW = Date.parse("2027-01-06T00:00:00Z");
const row = (over: Record<string, unknown> = {}) => ({
  planId: 4,
  conversationId: 9,
  clientName: "Olivia Hart",
  sessionIndex: 1,
  startsAt: "2027-01-07T04:00:00.000Z",
  durationMinutes: 120,
  ...over,
});

describe("held quotes on the river", () => {
  it("carries when a held quote lets its dates go", () => {
    const [busy] = readBoard(
      [row({ expiresAt: "2027-01-06T10:00:00.000Z", status: "pending" })],
      NOW
    );
    expect(busy).toMatchObject({
      kind: "pending",
      title: "Waiting for a deposit",
      who: "Olivia",
      heldUntil: Date.parse("2027-01-06T10:00:00Z"),
    });
  });

  it("marks a quote that holds nothing as unheld, with no deadline", () => {
    const [busy] = readBoard([row({ expiresAt: null })], NOW);
    expect(busy.heldUntil).toBeUndefined();
    expect(busy.unheld).toBe(true);
    expect(busy.title).toBe("Waiting for a deposit");
  });

  it("leaves out a lapsed quote and one whose hold has run out: its dates are free", () => {
    expect(
      readBoard(
        [
          row({ status: "lapsed" }),
          row({ planId: 5, expiresAt: "2027-01-05T23:00:00.000Z" }),
        ],
        NOW
      )
    ).toEqual([]);
  });
});
