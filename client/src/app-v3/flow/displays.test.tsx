import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatCents } from "@shared/fees";
import { Figure, Money } from "./Figure";
import {
  FreeBlock,
  Photo,
  Postcard,
  SittingBlock,
  blockHeight,
  sittingMoney,
} from "./Photo";
import { AvatarOrb, Ring, hueOf, initialsOf } from "./Ring";
import { SplitBar } from "./SplitBar";

function setReducedMotion(reduced: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: reduced && query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

/** A hand-cranked requestAnimationFrame, so a roll can be stepped through. */
function fakeFrames() {
  let queue: Array<[number, FrameRequestCallback]> = [];
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    queue.push([++id, fn]);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    queue = queue.filter(([h]) => h !== handle);
  });
  return (time: number) =>
    act(() => {
      const due = queue;
      queue = [];
      due.forEach(([, fn]) => fn(time));
    });
}

const visible = (container: HTMLElement) =>
  container.querySelector('.tf-num [aria-hidden="true"]')!.textContent;

describe("Money", () => {
  beforeEach(() => setReducedMotion(false));
  afterEach(() => vi.unstubAllGlobals());

  it("shows the amount in the words the server uses", () => {
    const { container } = render(<Money cents={20680} />);
    expect(visible(container)).toBe(formatCents(20680));
    expect(visible(container)).toBe("$206.80");
  });
  it("drops the cents off a whole-dollar amount when short, and keeps real cents", () => {
    const { container, rerender } = render(<Money cents={80000} short />);
    expect(visible(container)).toBe("$800");
    rerender(<Money cents={80050} short roll={false} />);
    expect(visible(container)).toBe("$800.50");
  });
  it("rolls from the last amount to the new one, and screen readers only hear the final amount", () => {
    const frame = fakeFrames();
    const { container, rerender } = render(<Money cents={10000} />);
    rerender(<Money cents={20000} />);
    expect(container.querySelector(".tf-sr")).toHaveTextContent("$200.00");
    frame(0);
    frame(240);
    const mid = Number(visible(container)!.replace("$", ""));
    expect(mid).toBeGreaterThan(100);
    expect(mid).toBeLessThan(200);
    frame(480);
    expect(visible(container)).toBe("$200.00");
  });
  it("moves in whole dollars mid-roll when short", () => {
    const frame = fakeFrames();
    const { container, rerender } = render(<Money cents={10000} short />);
    rerender(<Money cents={25000} short />);
    frame(0);
    frame(200);
    expect(visible(container)).toMatch(/^\$\d+$/);
    frame(480);
    expect(visible(container)).toBe("$250");
  });
  it("does not roll with reduced motion", () => {
    setReducedMotion(true);
    const frame = fakeFrames();
    const { container, rerender } = render(<Money cents={10000} />);
    rerender(<Money cents={20000} />);
    expect(visible(container)).toBe("$200.00");
    frame(100);
    expect(visible(container)).toBe("$200.00");
  });
  it("does not roll when told not to", () => {
    fakeFrames();
    const { container, rerender } = render(
      <Money cents={10000} roll={false} />
    );
    rerender(<Money cents={20000} roll={false} />);
    expect(visible(container)).toBe("$200.00");
  });
  it("takes another formatter", () => {
    const { container } = render(
      <Money
        cents={1234500}
        format={c => `A$${(c / 100).toLocaleString("en-AU")}`}
      />
    );
    expect(visible(container)).toBe("A$12,345");
  });
});

describe("Figure", () => {
  it("is the heading of the screen, with its caption", () => {
    render(<Figure caption="until Hana">1 h 20 m</Figure>);
    const heading = screen.getByRole("heading", { level: 1, name: "1 h 20 m" });
    expect(heading).toHaveClass("tf-figure");
    expect(heading).not.toHaveClass("is-long");
    expect(screen.getByText("until Hana")).toBeInTheDocument();
  });
  it("steps the size down for a long figure", () => {
    render(
      <Figure as="h2" small long>
        Wednesday 14 January
      </Figure>
    );
    expect(screen.getByRole("heading", { level: 2 })).toHaveClass(
      "tf-figure--sm",
      "is-long"
    );
  });
});

describe("Ring", () => {
  beforeEach(() => setReducedMotion(true));
  afterEach(() => vi.unstubAllGlobals());

  it("speaks its title and value", () => {
    render(<Ring value={0.25} title="Chair today" label="1.5 of 6 h" />);
    expect(
      screen.getByRole("img", { name: "Chair today, 1.5 of 6 h" })
    ).toBeInTheDocument();
  });
  it("falls back to a percentage, and clamps the value", () => {
    const { container } = render(<Ring value={1.4} tone="paid" />);
    expect(screen.getByRole("img", { name: "100%" })).toHaveClass(
      "tf-ring--paid"
    );
    const arc = container.querySelector<SVGCircleElement>(".tf-ring-value")!;
    expect(parseFloat(arc.style.strokeDashoffset)).toBe(0);
  });
  it("draws the arc to the value: a quarter leaves three quarters of the dash off", () => {
    const { container } = render(<Ring value={0.25} size={64} />);
    const arc = container.querySelector<SVGCircleElement>(".tf-ring-value")!;
    const c = Number(arc.getAttribute("stroke-dasharray"));
    expect(parseFloat(arc.style.strokeDashoffset)).toBeCloseTo(c * 0.75, 3);
  });
  it("hides an empty arc and can carry a second one", () => {
    const { container } = render(<Ring value={0} second={0.5} />);
    expect(
      container.querySelector<SVGCircleElement>(".tf-ring-value")!.style.opacity
    ).toBe("0");
    expect(container.querySelector(".tf-ring-second")).not.toBeNull();
  });
  it("starts empty and draws itself in when motion is allowed", () => {
    setReducedMotion(false);
    const frame = fakeFrames();
    const { container } = render(<Ring value={0.5} />);
    const arc = container.querySelector<SVGCircleElement>(".tf-ring-value")!;
    const c = Number(arc.getAttribute("stroke-dasharray"));
    expect(parseFloat(arc.style.strokeDashoffset)).toBeCloseTo(c, 3);
    frame(16);
    expect(parseFloat(arc.style.strokeDashoffset)).toBeCloseTo(c / 2, 3);
  });
});

describe("AvatarOrb", () => {
  beforeEach(() => setReducedMotion(true));

  it("shows initials, named for screen readers", () => {
    render(<AvatarOrb name="Hana Sato" />);
    expect(screen.getByRole("img", { name: "Hana Sato" })).toHaveTextContent(
      "HS"
    );
  });
  it("works out initials and a steady colour from the name", () => {
    expect(initialsOf("Theo")).toBe("T");
    expect(initialsOf("  mary  jane   watson ")).toBe("MW");
    expect(initialsOf(null)).toBe("?");
    expect(hueOf("Hana Sato")).toBe(hueOf("Hana Sato"));
    expect(hueOf("Hana Sato")).toBeGreaterThanOrEqual(0);
    expect(hueOf("Hana Sato")).toBeLessThan(360);
    expect(hueOf("")).toBe(260);
  });
  it("shows a photo, and falls back to initials if it fails to load", () => {
    const { container } = render(
      <AvatarOrb name="Hana Sato" src="/hana.jpg" />
    );
    const img = container.querySelector("img")!;
    expect(img).toHaveAttribute("src", "/hana.jpg");
    fireEvent.error(img);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("img", { name: "Hana Sato" })).toHaveTextContent(
      "HS"
    );
  });
  it("carries one arc or two, spoken with the name", () => {
    const { container, rerender } = render(
      <AvatarOrb name="Hana Sato" ring={0.5} />
    );
    expect(screen.getByRole("img", { name: "Hana Sato" })).toHaveClass(
      "tf-ring"
    );
    expect(container.querySelector(".tf-ring-second")).toBeNull();
    rerender(
      <AvatarOrb
        name="Hana Sato"
        ring={{ value: 0.5, second: 0.25, tone: "paid", label: "2 of 4 done" }}
      />
    );
    expect(
      screen.getByRole("img", { name: "Hana Sato, 2 of 4 done" })
    ).toHaveClass("tf-ring--paid");
    expect(container.querySelector(".tf-ring-second")).not.toBeNull();
  });
});

describe("SplitBar", () => {
  const parts = [
    { value: 200, tone: "paid" as const, label: "Paid", amount: "$200" },
    {
      value: 200,
      tone: "accent" as const,
      label: "Paying now",
      amount: "$200",
    },
    { value: 400, tone: "hatch" as const, label: "On the day", amount: "$400" },
  ];
  it("speaks every part with its amount", () => {
    render(<SplitBar label="Sitting total" parts={parts} />);
    expect(
      screen.getByRole("img", {
        name: "Sitting total, Paid $200, Paying now $200, On the day $400",
      })
    ).toBeInTheDocument();
  });
  it("sizes each part by its share", () => {
    const { container } = render(<SplitBar parts={parts} />);
    const widths = Array.from(
      container.querySelectorAll<HTMLElement>(".tf-split-bar > div")
    ).map(d => d.style.width);
    expect(widths).toEqual([
      "calc(25% - 2px)",
      "calc(25% - 2px)",
      "calc(50% - 0px)",
    ]);
  });
  it("hides an empty part, and keeps its legend only when asked", () => {
    const { container } = render(
      <SplitBar
        parts={[
          { value: 6, label: "Booked", amount: "6 h" },
          { value: 0, label: "Held", amount: "0 h" },
          { value: 0, label: "Offered", amount: "0 h", always: true },
        ]}
      />
    );
    const bars = container.querySelectorAll<HTMLElement>(".tf-split-bar > div");
    expect(bars[0].style.width).toBe("calc(100% - 0px)");
    expect(bars[1].style.display).toBe("none");
    const legend = container.querySelector(".tf-split-legend")!;
    expect(legend).toHaveTextContent("Booked");
    expect(legend).toHaveTextContent("Offered");
    expect(legend).not.toHaveTextContent("Held");
  });
  it("can go without a legend", () => {
    const { container } = render(<SplitBar parts={parts} legend={false} />);
    expect(container.querySelector(".tf-split-legend")).toBeNull();
  });
});

describe("Photo and Postcard", () => {
  it("holds its shape and describes the photo", () => {
    const { container } = render(
      <Photo src="/a.jpg" alt="Fine-line arrow on a forearm" ratio="1 / 1" />
    );
    const img = screen.getByRole("img", {
      name: "Fine-line arrow on a forearm",
    });
    expect(img).toHaveAttribute("loading", "lazy");
    expect(
      (container.firstElementChild as HTMLElement).style.getPropertyValue(
        "--ratio"
      )
    ).toBe("1 / 1");
  });
  it("leaves a calm placeholder when the photo is missing or broken", () => {
    const { container } = render(<Photo src="/a.jpg" alt="Reference" />);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("img", { name: "Reference" })).toHaveClass(
      "tf-photo-empty"
    );
  });
  it("is a button named by the client and the request", () => {
    const open = vi.fn();
    render(
      <Postcard
        src="/rory.jpg"
        name="Rory"
        sub="Medium, within a month"
        tag="New"
        tagRight="2 h ago"
        onClick={open}
      />
    );
    const card = screen.getByRole("button", { name: /Rory/ });
    expect(card).toHaveTextContent("Medium, within a month");
    expect(card).toHaveTextContent("New");
    fireEvent.click(card);
    expect(open).toHaveBeenCalledTimes(1);
  });
  it("shows the idea as the picture when there is no photo, or the photo fails", () => {
    const { container, rerender } = render(
      <Postcard idea="A heron in reeds" name="Sofia" hue={200} />
    );
    expect(screen.getByText("A heron in reeds")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<Postcard src="/gone.jpg" idea="A heron in reeds" name="Sofia" />);
    fireEvent.error(container.querySelector("img")!);
    expect(screen.getByText("A heron in reeds")).toBeInTheDocument();
  });
});

describe("SittingBlock and FreeBlock", () => {
  it("is 40 px an hour and never shorter than 54 px", () => {
    expect(blockHeight(240)).toBe(160);
    expect(blockHeight(90)).toBe(60);
    expect(blockHeight(30)).toBe(54);
  });
  it("puts the money status into words", () => {
    expect(sittingMoney("pending", "pending_deposit").words).toBe(
      "Awaiting deposit"
    );
    expect(sittingMoney("confirmed", "deposit_paid").words).toBe(
      "Deposit paid"
    );
    expect(sittingMoney("completed", "deposit_paid")).toMatchObject({
      words: "Balance due",
      tone: "waiting",
    });
    expect(sittingMoney("completed", "fully_paid")).toMatchObject({
      words: "Paid in full",
      tone: "paid",
    });
    // a no-show is marked, never shown as a paid deposit or a balance to chase
    expect(sittingMoney("no-show", "deposit_paid")).toMatchObject({
      words: "No-show",
      tone: "attention",
    });
    expect(sittingMoney("confirmed", "fully_paid").words).toBe("Paid in full");
  });
  it("sizes the photo to the sitting and names the button with the money status", () => {
    const open = vi.fn();
    render(
      <SittingBlock
        src="/hana.jpg"
        name="Hana"
        sub="2 of 4, 10:00 am"
        minutes={240}
        state="confirmed"
        pay="deposit_paid"
        label="Hana Sato, sitting 2 of 4, 10:00 am"
        onClick={open}
      />
    );
    const block = screen.getByRole("button", {
      name: "Hana Sato, sitting 2 of 4, 10:00 am, Deposit paid",
    });
    expect(block.style.getPropertyValue("--h")).toBe("160px");
    expect(block).toHaveTextContent("Deposit paid");
    fireEvent.click(block);
    expect(open).toHaveBeenCalledTimes(1);
  });
  it("marks a pending and a finished sitting, and takes its own height", () => {
    const { container, rerender } = render(
      <SittingBlock
        name="Rory"
        sub="4:30 pm"
        minutes={120}
        height={72}
        state="pending"
        pay="pending_deposit"
      />
    );
    const block = () => container.firstElementChild as HTMLElement;
    expect(block()).toHaveClass("is-pending");
    expect(block().style.getPropertyValue("--h")).toBe("72px");
    expect(block()).toHaveTextContent("Awaiting deposit");
    rerender(
      <SittingBlock
        name="Rory"
        sub="4:30 pm"
        minutes={120}
        state="completed"
        pay="deposit_paid"
      />
    );
    expect(block()).toHaveClass("is-done");
    expect(block()).toHaveTextContent("Balance due");
  });
  it("draws open time to the same scale", () => {
    const fill = vi.fn();
    render(
      <FreeBlock
        minutes={120}
        sub="2:00 pm to 4:00 pm"
        action="Fill"
        onClick={fill}
      >
        <b>$320 open</b>, 2 h free
      </FreeBlock>
    );
    const block = screen.getByRole("button", { name: /\$320 open, 2 h free/ });
    expect(block.style.getPropertyValue("--h")).toBe("80px");
    fireEvent.click(block);
    expect(fill).toHaveBeenCalledTimes(1);
  });
});
