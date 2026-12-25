import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { balanceCaption } from "./BalancePay";
import { ZoneNote } from "./ZoneNote";
import { heldUntilText, payByText, planZone } from "./payWords";

/** The phone this is read on. Only what names the zone looks at it. */
const phoneIn = (timeZone: string) => {
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(
    function (this: Intl.DateTimeFormat) {
      return { ...real.call(this), timeZone };
    }
  );
};
beforeEach(() => phoneIn("Europe/London"));
afterEach(() => vi.restoreAllMocks());

// 10 am on Saturday 9 January 2027 in Sydney
const AT = new Date(Date.UTC(2027, 0, 8, 23));
const NOW = Date.UTC(2027, 0, 4);

describe("paying, on the artist's clock", () => {
  it.each([
    ["Australia/Sydney", /Sat 9 Jan.*10:00 am/i, "Sydney"],
    ["Australia/Perth", /Sat 9 Jan.*7:00 am/i, "Perth"],
    ["Pacific/Auckland", /Sat 9 Jan.*12:00 pm/i, "Auckland"],
  ])("says when to pay by in %s", (zone, words, place) => {
    expect(payByText(AT, NOW, zone)).toMatch(words);
    // a book-now hold lasts minutes, so it gives the time alone
    expect(heldUntilText(AT, NOW, zone)).toContain(
      `until ${/\d+:00 [ap]m/.exec(words.source)![0]}.`
    );
    render(<ZoneNote timeZone={zone} />);
    expect(screen.getByText(`Times are in ${place} time.`)).toBeTruthy();
  });

  it("does not name the zone to someone already in it", () => {
    phoneIn("Australia/Perth");
    const { container } = render(<ZoneNote timeZone="Australia/Perth" />);
    expect(container.textContent).toBe("");
  });

  it("reads a quote's zone from its message", () => {
    const plan = (metadata: unknown) => ({ message: { metadata } }) as any;
    expect(
      planZone(
        plan(JSON.stringify({ scheduling: { timeZone: "Australia/Perth" } }))
      )
    ).toBe("Australia/Perth");
    expect(planZone(plan("{}"))).toBe("Australia/Brisbane");
  });

  it("gives the balance's day on the artist's clock and names it", () => {
    // 1 am on the 9th in Sydney, still the 8th in Perth
    const late = new Date(Date.UTC(2027, 0, 8, 14)).toISOString();
    expect(balanceCaption(late, "Australia/Sydney")).toBe(
      "the balance for Sat 9 Jan, Sydney time"
    );
    expect(balanceCaption(late, "Australia/Perth")).toBe(
      "the balance for Fri 8 Jan, Perth time"
    );
    phoneIn("Australia/Sydney");
    expect(balanceCaption(late, "Australia/Sydney")).toBe(
      "the balance for Sat 9 Jan"
    );
  });
});
