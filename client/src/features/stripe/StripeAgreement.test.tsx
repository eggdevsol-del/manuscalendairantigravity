import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
vi.mock("@/lib/trpc", () => ({ trpc: {} }));
import { StripeAgreement } from "./OnboardingWizard";

it("names Tattoi and links what Stripe asks for", () => {
  const { container } = render(<StripeAgreement />);
  expect(container).toHaveTextContent(
    "allow Tattoi to share your details with Stripe to process payments"
  );
  expect(screen.getAllByRole("link").map(a => a.getAttribute("href"))).toEqual([
    "https://stripe.com/connect-account/legal/full",
    "https://stripe.com/privacy",
    "https://stripe.com/legal/acquirer-disclosure",
  ]);
  for (const file of [
    "client/src/features/stripe/OnboardingWizard.tsx",
    "client/src/pages/BankPayoutsPage.tsx",
  ])
    expect(readFileSync(file, "utf8")).not.toMatch(/d\.o\.t\.s/i);
});
