import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { calculateBookingPaymentSplit } from "@shared/fees";
import { formatAud, formatAudShort, proposalMoney } from "./money";
import { ProposalPreview } from "./ProposalPreview";

const NOW = new Date("2026-12-15T00:00:00Z");
/** Brisbane is UTC+10 all year: 01:00 UTC is 11:00 am there. */
const at = (day: string, utcHour = 1) =>
  new Date(`${day}T${String(utcHour).padStart(2, "0")}:00:00Z`);

describe("money words", () => {
  it("writes cents as Australian dollars from the shared formatter", () => {
    expect(formatAud(20680)).toBe("A$206.80");
    expect(formatAud(680)).toBe("A$6.80");
    expect(formatAud(1293600)).toBe("A$12,936.00");
    expect(formatAud(100000000)).toBe("A$1,000,000.00");
    expect(formatAud(-2500)).toBe("-A$25.00");
    expect(formatAudShort(80000)).toBe("A$800");
    expect(formatAudShort(80050)).toBe("A$800.50");
  });
});

describe("proposalMoney", () => {
  it("works out the A$800 quote on the Free plan: A$200.00 deposit, A$6.80 fee, A$206.80 today", () => {
    const money = proposalMoney({ priceCents: 80000, tier: "free" });
    expect(money).toEqual({
      totalCents: 80000,
      eachCents: 80000,
      depositCents: 20000,
      feeCents: 680,
      payTodayCents: 20680,
      pct: 25,
      onDayCents: 60000,
      onDayFeeCents: 2040,
    });
  });

  it("is the server's own split, never its own sums", () => {
    const split = calculateBookingPaymentSplit(45000, 40, "pro", 4);
    const money = proposalMoney({
      priceCents: 45000,
      sittings: 4,
      tier: "pro",
      depositPercent: 40,
    });
    expect(money.depositCents).toBe(split.totalDepositCents);
    expect(money.feeCents).toBe(split.depositFees.platformFeeCents);
    expect(money.payTodayCents).toBe(split.depositFees.clientTotalCents);
    expect(money.onDayCents).toBe(split.balancePerSittingCents);
    expect(money.totalCents).toBe(180000);
    expect(money.pct).toBe(40);
  });

  it("keeps the deposit at 25% on Free whatever is asked, and the fee at its A$5 floor", () => {
    const money = proposalMoney({
      priceCents: 40000,
      tier: "free",
      depositPercent: 50,
    });
    expect(money.pct).toBe(25);
    expect(money.depositCents).toBe(10000);
    expect(money.feeCents).toBe(500);
    expect(money.payTodayCents).toBe(10500);
  });
});

describe("ProposalPreview", () => {
  it("shows the client the service, the date, the split and what they pay today", () => {
    render(
      <ProposalPreview
        serviceName="Day session"
        minutes={240}
        starts={[at("2026-12-17")]}
        money={proposalMoney({ priceCents: 80000, tier: "free" })}
        side="client"
        status={{ tone: "waiting", text: "Held until tomorrow 11:00 am" }}
        now={NOW}
      />
    );
    expect(screen.getByText("Quote")).toHaveClass("tf-over");
    expect(screen.getByRole("heading", { name: "Day session" })).toBeTruthy();
    expect(screen.getByText("1 sitting, 4 h")).toBeTruthy();
    expect(screen.getByText("A$800")).toBeTruthy();
    const dates = within(screen.getByRole("list", { name: "Sitting dates" }));
    expect(dates.getAllByRole("listitem")).toHaveLength(1);
    expect(dates.getByText("Thu 17 Dec")).toBeTruthy();
    expect(dates.getByText("11:00 am to 3:00 pm")).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: "How the price is paid, Deposit 25% A$200.00, On the day A$600.00",
      })
    ).toBeTruthy();
    expect(screen.getByText("You pay today")).toBeTruthy();
    const figure = document.querySelector(".tf-prop-fig")!;
    expect(figure.querySelector(".tf-sr")).toHaveTextContent("A$206.80");
    expect(
      screen.getByText(
        "Includes the A$6.80 booking fee. On the day: A$600.00 and a A$20.40 booking fee"
      )
    ).toBeTruthy();
    expect(screen.getByText("Held until tomorrow 11:00 am")).toHaveClass(
      "tf-status-line"
    );
    expect(document.querySelector(".tf-dot--waiting")).not.toBeNull();
  });

  it("words it for the artist with the client's first name", () => {
    render(
      <ProposalPreview
        serviceName="Flash piece"
        minutes={90}
        starts={[at("2026-12-17")]}
        money={proposalMoney({ priceCents: 40000, tier: "free" })}
        side="artist"
        clientFirstName="Rory"
        now={NOW}
      />
    );
    expect(screen.getByText("Rory pays today")).toBeTruthy();
    expect(screen.getByText("1 sitting, 1 h 30 m")).toBeTruthy();
    expect(screen.getByText("11:00 am to 12:30 pm")).toBeTruthy();
  });

  it("lists up to four sittings, each with its date, and the price of each", () => {
    const starts = ["2026-12-17", "2027-01-14", "2027-02-11", "2027-03-11"].map(
      d => at(d)
    );
    render(
      <ProposalPreview
        serviceName="Half sleeve"
        minutes={240}
        starts={starts}
        money={proposalMoney({ priceCents: 80000, sittings: 4, tier: "free" })}
        side="client"
        now={NOW}
      />
    );
    expect(screen.getByText("4 sittings, 4 h each")).toBeTruthy();
    expect(screen.getByText("A$3,200")).toBeTruthy();
    expect(screen.getByText("A$800 each")).toBeTruthy();
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(4);
    // within eleven months: no years
    expect(items[3]).toHaveTextContent("Thu 11 Mar");
    expect(items[3]).not.toHaveTextContent("2027");
    expect(
      screen.getByText(
        "Includes the A$27.20 booking fee. On each sitting day: A$600.00 and a A$20.40 booking fee"
      )
    ).toBeTruthy();
    expect(document.querySelector(".tf-prop-fig .tf-sr")).toHaveTextContent(
      "A$827.20"
    );
  });

  it("folds a long run of dates, shows the year when it runs far ahead, and marks a taken date", () => {
    const starts = [
      "2026-12-17",
      "2027-02-11",
      "2027-04-15",
      "2027-06-17",
      "2027-12-16",
    ].map(d => at(d));
    render(
      <ProposalPreview
        serviceName="Back piece"
        minutes={300}
        starts={starts}
        stuck={[1, 3]}
        money={proposalMoney({ priceCents: 100000, sittings: 5, tier: "pro" })}
        side="client"
        now={NOW}
      />
    );
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent("Thu 17 Dec");
    expect(items[0]).not.toHaveTextContent("2026");
    expect(items[1]).toHaveTextContent("Thu 11 Feb 2027");
    expect(items[1]).toHaveClass("is-taken");
    expect(items[1]).toHaveTextContent("Taken");
    expect(items[3]).toHaveTextContent(
      "and 2 more, the last on Thu 16 Dec 2027. Thu 17 Jun 2027 is taken"
    );
    expect(items[3]).toHaveClass("is-taken");
  });

  it("says so when no date is chosen yet, and shows times in the artist's timezone", () => {
    const { rerender } = render(
      <ProposalPreview
        serviceName="Flash piece"
        minutes={120}
        starts={[]}
        money={proposalMoney({ priceCents: 40000, tier: "free" })}
        side="client"
        now={NOW}
      />
    );
    expect(screen.getByText("No date chosen yet")).toBeTruthy();
    expect(screen.getByText("1 sitting, 2 h")).toBeTruthy();
    rerender(
      <ProposalPreview
        serviceName="Flash piece"
        minutes={120}
        starts={[at("2026-12-17")]}
        money={proposalMoney({ priceCents: 40000, tier: "free" })}
        side="client"
        timeZone="Australia/Perth"
        now={NOW}
      />
    );
    expect(screen.getByText("9:00 am to 11:00 am")).toBeTruthy();
  });
});
