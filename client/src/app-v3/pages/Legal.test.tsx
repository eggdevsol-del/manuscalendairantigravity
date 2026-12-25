import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CONSUMER_RIGHTS_LINE,
  DEFAULT_CANCELLATION_POLICY,
} from "@shared/cancellationPolicy";

vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: null }) }));
import { TermsOfService } from "./Legal";

describe("the date on the Terms", () => {
  it("is the day the wording last changed", () => {
    render(<TermsOfService />);
    expect(screen.getByText("Last updated 26 December 2026")).toBeVisible();
  });
});

describe("the Terms on cancellations", () => {
  it("say what the pay screens say", () => {
    render(<TermsOfService />);
    expect(DEFAULT_CANCELLATION_POLICY).toBe("Deposits are non-refundable.");
    expect(CONSUMER_RIGHTS_LINE).toBe(
      "Your rights under consumer law still apply."
    );
    expect(
      screen.getByText(
        /standard policy applies: “Deposits are non-refundable\.”/
      )
    ).toHaveTextContent(/shown to the client before they pay/);
    expect(
      screen.getByText(/Nothing in these terms limits rights/)
    ).toBeInTheDocument();
  });
});
