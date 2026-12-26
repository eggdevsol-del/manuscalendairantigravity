import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONSUMER_RIGHTS_LINE,
  DEFAULT_CANCELLATION_POLICY,
} from "@shared/cancellationPolicy";
import {
  BOOKING_FEE_MINIMUM,
  BOOKING_FEE_PERCENT,
  FREE_ARTIST_FEE_PERCENT,
  PRO_PRICE,
  STUDIO_PRICE,
  SUPPLIER_FEE_PERCENT,
} from "@shared/feeWords";

const auth = vi.hoisted(() => ({ user: null as null | { role: string } }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: auth.user, logout: vi.fn() }),
}));
import DeleteAccount from "./DeleteAccount";
import { LEGAL_REVIEWED, PrivacyPolicy, TermsOfService } from "./Legal";
import {
  DELETION_KEEPS,
  DELETION_REMOVES,
  DELETION_SETTLE_FIRST,
  DELETION_WHY_KEPT,
} from "./accountDeletionWords";

beforeEach(() => {
  auth.user = null;
  vi.unstubAllEnvs();
});
const read = (page: React.ReactElement) =>
  render(page).container.textContent!.replace(/\s+/g, " ");
/** The words under one heading. */
const under = (page: React.ReactElement, title: string) => {
  render(page);
  return screen
    .getByRole("heading", { level: 2, name: title })
    .closest("section")!
    .textContent!.replace(/\s+/g, " ");
};
const links = (container: HTMLElement) =>
  within(container)
    .getAllByRole("link")
    .map(a => a.getAttribute("href"));

describe.each([
  ["Terms", TermsOfService],
  ["Privacy", PrivacyPolicy],
  ["Delete account", DeleteAccount],
])("%s", (_name, Page) => {
  it("shows visitors no unfinished notes and no em dashes", () => {
    const words = read(<Page />);
    expect(words).not.toMatch(
      /\[|\]|OWNER|LAWYER|TODO|TBC|To be confirmed|undefined|NaN|—/
    );
  });
});
describe.each([
  ["Terms", TermsOfService],
  ["Privacy", PrivacyPolicy],
])("%s", (_name, Page) => {
  it("is dated, and says it is a draft until a lawyer has approved it", () => {
    render(<Page />);
    expect(screen.getByText("Last updated 26 December 2026")).toBeVisible();
    expect(LEGAL_REVIEWED).toBe(false);
    expect(screen.getByRole("note")).toHaveTextContent(/^Draft\./);
  });
  it.each([
    [null, null],
    ["client", "/settings"],
    ["artist", "/settings"],
    ["merchant", "/account-settings"],
  ])("has the right way back for %s", (role, href) => {
    auth.user = role ? { role } : null;
    render(<Page />);
    const back = screen.queryByRole("link", { name: "Back" });
    if (href) expect(back).toHaveAttribute("href", href);
    else expect(back).toBeNull();
  });
  it("promises no notice, tool or speed that Tattoi does not have", () => {
    const words = read(<Page />);
    for (const untrue of [
      /24 hours/,
      /tell you in the app/,
      /notice in the app/,
      /deleted or de-identified/,
      /only to provide their service/,
      /You can give evidence/,
      /create orders in it/,
      /alerts off in Settings/,
      /no supplier fee/i,
    ])
      expect(words).not.toMatch(untrue);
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

describe("the Terms on money", () => {
  it("take every fee and price from the shared constants", () => {
    const fees = under(<TermsOfService />, "Prices and fees");
    expect(fees).toContain(
      `Booking fee: ${BOOKING_FEE_PERCENT} of each card payment, with a minimum of A${BOOKING_FEE_MINIMUM}, or NZ${BOOKING_FEE_MINIMUM}`
    );
    expect(fees).toContain(`Free plan pay ${FREE_ARTIST_FEE_PERCENT} of`);
    expect(fees).toContain(
      `Supplier fee: suppliers pay ${SUPPLIER_FEE_PERCENT} of each sale`
    );
    const plans = screen.getByText(/Free has no monthly charge/);
    expect(plans).toHaveTextContent(`Pro is A${PRO_PRICE} a month`);
    expect(plans).toHaveTextContent(`Studio is A${STUDIO_PRICE} a month`);
  });
  it("tell suppliers about their fee, their orders and Shopify", () => {
    const words = under(<TermsOfService />, "For suppliers");
    expect(words).toContain(
      `The Supplier fee is ${SUPPLIER_FEE_PERCENT} of each sale made in your own Tattoi store, worked out on products plus delivery`
    );
    expect(words).toContain("They are not sent to your Shopify store.");
    expect(words).toContain("Stripe Connected Account Agreement");
  });
  it("put lost disputes on suppliers as well as artists, with evidence by email", () => {
    const words = under(
      <TermsOfService />,
      "Card payment disputes: artists and suppliers"
    );
    expect(words).toContain("write to privacy@tattoi.app as soon as you can");
    expect(words).toContain("your share of that payment is taken back");
  });
  it("say who is paid for a directory supply order", () => {
    expect(
      under(<TermsOfService />, "For artists: buying supplies")
    ).toContain("You pay Tattoi, and the supplier sends the goods.");
  });
  it("link what Stripe and Google ask for", () => {
    const { container } = render(<TermsOfService />);
    expect(links(container)).toEqual(
      expect.arrayContaining([
        "https://stripe.com/connect-account/legal/full",
        "https://stripe.com/legal/acquirer-disclosure",
        "https://maps.google.com/help/terms_maps/",
      ])
    );
  });
});

describe("the Privacy Policy", () => {
  it("names the companies information goes to", () => {
    const words = under(<PrivacyPolicy />, "Companies we use");
    for (const company of [
      "Stripe",
      "OpenAI",
      "Google",
      "OpenStreetMap",
      "unpkg",
      "Cloudflare",
      "Railway",
      "Resend",
      "Twilio",
      "OneSignal",
      "Mozilla",
      "Shopify",
      "RapidAPI",
    ])
      expect(words).toContain(company);
  });
  it("says what goes to the AI, and what is taken out first", () => {
    const words = under(<PrivacyPolicy />, "AI features");
    expect(words).toContain("A summary for your artist.");
    expect(words).toContain("up to 120 recent text messages");
    expect(words).toContain(
      "links, email addresses, phone and account numbers, social names and street addresses"
    );
    expect(words).toContain("The software can miss things");
  });
  it("says who sees bank details, calendars and a buyer's details", () => {
    const words = read(<PrivacyPolicy />);
    expect(words).toContain("anyone who has that payment link");
    expect(words).toContain("private calendar address");
    expect(words).toContain(
      "the seller sees your name, email, phone, delivery address and order"
    );
  });
  it("links both regulators and the policies it relies on", () => {
    const { container } = render(<PrivacyPolicy />);
    expect(links(container)).toEqual(
      expect.arrayContaining([
        "https://www.oaic.gov.au",
        "https://www.privacy.org.nz",
        "https://stripe.com/privacy",
        "https://policies.google.com/privacy",
        "/delete-account",
      ])
    );
  });
  it("mentions the page counter only where it is switched on", () => {
    vi.stubEnv("VITE_ANALYTICS_ENDPOINT", "");
    vi.stubEnv("VITE_ANALYTICS_WEBSITE_ID", "");
    expect(read(<PrivacyPolicy />)).not.toContain("Umami");
    vi.stubEnv("VITE_ANALYTICS_ENDPOINT", "https://count.example");
    vi.stubEnv("VITE_ANALYTICS_WEBSITE_ID", "1");
    expect(read(<PrivacyPolicy />)).toContain("Umami");
  });
});

describe("what deletion does", () => {
  it.each([
    ["the policy", PrivacyPolicy],
    ["the public page", DeleteAccount],
  ])("is the same on %s", (_name, Page) => {
    const words = read(<Page />);
    for (const line of [
      DELETION_REMOVES,
      DELETION_WHY_KEPT,
      ...DELETION_KEEPS,
      ...DELETION_SETTLE_FIRST,
    ])
      expect(words).toContain(line);
  });
  it("names the records people would not expect to stay", () => {
    const kept = DELETION_KEEPS.join(" ");
    for (const record of [
      /delivery address/,
      /health answers/,
      /date of birth/,
      /Messages/,
      /Notes and tags/,
      /photo files/,
      /tax numbers/,
    ])
      expect(kept).toMatch(record);
  });
});
