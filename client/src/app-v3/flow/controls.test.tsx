import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  Button,
  Card,
  Check,
  Chip,
  Chips,
  CopyButton,
  IconButton,
  KV,
  Row,
  SectionLabel,
  StatusChip,
  StatusLine,
  Stepper,
  Steps,
  TextField,
  Toggle,
} from "./controls";
import { cx } from "./cx";
import { Icon, ICON_NAMES } from "./icons";
import { Wallpaper } from "./Wallpaper";

describe("cx", () => {
  it("joins what is truthy and drops the rest", () => {
    expect(cx("a", false, null, undefined, 0, "", "b")).toBe("a b");
  });
});

describe("Icon", () => {
  it("draws every icon as a decorative 1.75 px stroke", () => {
    for (const name of ICON_NAMES) {
      const { container, unmount } = render(<Icon name={name} />);
      const svg = container.querySelector("svg")!;
      expect(svg).toHaveAttribute("aria-hidden", "true");
      expect(svg).toHaveAttribute(
        "stroke-width",
        name === "more" ? "2.6" : "1.75"
      );
      expect(svg.querySelectorAll("path").length).toBeGreaterThan(0);
      unmount();
    }
  });
});

describe("Wallpaper", () => {
  it("is decorative and carries two lights and the veil", () => {
    const { container } = render(<Wallpaper />);
    const wall = container.firstElementChild!;
    expect(wall).toHaveAttribute("aria-hidden", "true");
    expect(wall).toHaveClass("tf-wall", "tf-wall--app");
    expect(wall.querySelectorAll(".tf-glow")).toHaveLength(2);
    expect(wall.querySelector(".tf-wall-scrim")).not.toBeNull();
  });
  it("previews another wallpaper in a small box", () => {
    const { container } = render(<Wallpaper mini wall="white" />);
    expect(container.firstElementChild).toHaveClass("tf-wall--mini");
    expect(container.firstElementChild).toHaveAttribute("data-wall", "white");
  });
});

describe("Card", () => {
  it("is a plain box by default and a real button when it can be tapped", () => {
    const tap = vi.fn();
    const { rerender } = render(<Card tight>Words</Card>);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Words")).toHaveClass("tf-card", "tf-card--tight");
    rerender(<Card onClick={tap}>Words</Card>);
    fireEvent.click(screen.getByRole("button", { name: "Words" }));
    expect(tap).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button")).toHaveAttribute("type", "button");
  });
  it("is a link when given a path", () => {
    render(<Card href="/calendar">Calendar</Card>);
    expect(screen.getByRole("link", { name: "Calendar" })).toHaveAttribute(
      "href",
      "/calendar"
    );
  });
});

describe("Button and IconButton", () => {
  it("never submits a form unless asked to", () => {
    render(
      <>
        <Button>Plain</Button>
        <Button type="submit">Save</Button>
      </>
    );
    expect(screen.getByRole("button", { name: "Plain" })).toHaveAttribute(
      "type",
      "button"
    );
    expect(screen.getByRole("button", { name: "Save" })).toHaveAttribute(
      "type",
      "submit"
    );
  });
  it("takes its look from kind and size", () => {
    render(
      <Button kind="primary" big icon="check">
        Arrived
      </Button>
    );
    const button = screen.getByRole("button", { name: "Arrived" });
    expect(button).toHaveClass("tf-btn", "tf-btn--primary", "tf-btn--big");
    expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
  it("does nothing while disabled", () => {
    const tap = vi.fn();
    render(
      <Button disabled onClick={tap}>
        Send
      </Button>
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(tap).not.toHaveBeenCalled();
  });
  it("becomes a link with a path, and stays a disabled button if disabled", () => {
    const { rerender } = render(<Button href="/money">Money</Button>);
    expect(screen.getByRole("link", { name: "Money" })).toHaveAttribute(
      "href",
      "/money"
    );
    rerender(
      <Button href="/money" disabled>
        Money
      </Button>
    );
    expect(screen.getByRole("button", { name: "Money" })).toBeDisabled();
  });
  it("names an icon button and reads its badge out", () => {
    const tap = vi.fn();
    render(
      <IconButton icon="message" label="Messages" badge={3} onClick={tap} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Messages, 3 new" }));
    expect(tap).toHaveBeenCalledTimes(1);
    expect(screen.getByText("3")).toHaveAttribute("aria-hidden", "true");
  });
  it("shows no badge at zero", () => {
    render(<IconButton icon="message" label="Messages" badge={0} />);
    expect(
      screen.getByRole("button", { name: "Messages" })
    ).toBeInTheDocument();
  });
});

describe("Chip and Chips", () => {
  it("is a quiet fact without a tap, and a pressed button with one", () => {
    const tap = vi.fn();
    render(
      <>
        <Chip tone="attention">Latex allergy</Chip>
        <Chip on onClick={tap} sub="10:00 am">
          Thu 17 Dec
        </Chip>
      </>
    );
    expect(screen.getByText("Latex allergy").tagName).toBe("SPAN");
    const button = screen.getByRole("button", { name: /Thu 17 Dec/ });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button).toHaveTextContent("10:00 am");
    fireEvent.click(button);
    expect(tap).toHaveBeenCalledTimes(1);
  });

  function Single({ allowNone = false }: { allowNone?: boolean }) {
    const [value, setValue] = useState<string | null>("Medium");
    return (
      <Chips
        label="Size"
        options={[
          "Small",
          "Medium",
          { value: "Large", label: "Large", disabled: true },
        ]}
        value={value}
        onChange={setValue}
        allowNone={allowNone}
      />
    );
  }
  it("picks one, and keeps the choice when it is tapped again", () => {
    render(<Single />);
    const group = screen.getByRole("group", { name: "Size" });
    const pressed = () =>
      within(group)
        .getAllByRole("button")
        .filter(b => b.getAttribute("aria-pressed") === "true")
        .map(b => b.textContent);
    expect(pressed()).toEqual(["Medium"]);
    fireEvent.click(screen.getByRole("button", { name: "Small" }));
    expect(pressed()).toEqual(["Small"]);
    fireEvent.click(screen.getByRole("button", { name: "Small" }));
    expect(pressed()).toEqual(["Small"]);
    expect(screen.getByRole("button", { name: "Large" })).toBeDisabled();
  });
  it("can clear the choice when none is allowed", () => {
    render(<Single allowNone />);
    fireEvent.click(screen.getByRole("button", { name: "Medium" }));
    expect(
      screen
        .getAllByRole("button")
        .every(b => b.getAttribute("aria-pressed") === "false")
    ).toBe(true);
  });
  it("picks any number with multi", () => {
    const change = vi.fn();
    render(
      <Chips
        label="Days"
        multi
        options={["Mon", "Tue", "Wed"]}
        values={["Tue"]}
        onChange={change}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Wed" }));
    expect(change).toHaveBeenLastCalledWith(["Tue", "Wed"]);
    fireEvent.click(screen.getByRole("button", { name: "Tue" }));
    expect(change).toHaveBeenLastCalledWith([]);
  });
});

describe("Toggle, Check and Stepper", () => {
  it("is a named switch that asks for the opposite state", () => {
    const change = vi.fn();
    const { rerender } = render(
      <Toggle checked={false} label="Reminders" onChange={change} />
    );
    const toggle = screen.getByRole("switch", { name: "Reminders" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(change).toHaveBeenLastCalledWith(true);
    rerender(<Toggle checked label="Reminders" onChange={change} />);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(change).toHaveBeenLastCalledWith(false);
  });
  it("can take its name from visible words, and ignores taps while disabled", () => {
    const change = vi.fn();
    render(
      <>
        <span id="quiet">Quiet hours</span>
        <Toggle checked={false} labelledBy="quiet" onChange={change} disabled />
      </>
    );
    fireEvent.click(screen.getByRole("switch", { name: "Quiet hours" }));
    expect(change).not.toHaveBeenCalled();
  });
  it("is a named tick box", () => {
    const change = vi.fn();
    render(<Check checked label="Aftercare read" onChange={change} />);
    const box = screen.getByRole("checkbox", { name: "Aftercare read" });
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(change).toHaveBeenLastCalledWith(false);
  });
  it("steps within its limits and names both buttons", () => {
    function Example() {
      const [n, setN] = useState(2);
      return (
        <Stepper
          value={n}
          min={1}
          max={3}
          label="sittings"
          format={v => `${v} sittings`}
          onChange={setN}
        />
      );
    }
    render(<Example />);
    const less = screen.getByRole("button", { name: "Fewer sittings" });
    const more = screen.getByRole("button", { name: "More sittings" });
    fireEvent.click(more);
    expect(screen.getByText("3 sittings")).toBeInTheDocument();
    expect(more).toBeDisabled();
    fireEvent.click(less);
    fireEvent.click(less);
    expect(screen.getByText("1 sittings")).toBeInTheDocument();
    expect(less).toBeDisabled();
  });
});

describe("TextField", () => {
  it("ties the label and the hint to the input", () => {
    const change = vi.fn();
    render(
      <TextField
        label="Page address"
        value="hartley ink"
        onChange={change}
        hint="Use letters, numbers and dashes only"
        tone="bad"
      />
    );
    const input = screen.getByLabelText("Page address");
    expect(input).toHaveValue("hartley ink");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(
      "Use letters, numbers and dashes only"
    );
    fireEvent.change(input, { target: { value: "hartley-ink" } });
    expect(change).toHaveBeenLastCalledWith("hartley-ink");
  });
  it("can be a text area with a counter, and keeps a hidden label readable", () => {
    render(
      <>
        <TextField
          label="Note"
          multiline
          value="Hi"
          onChange={() => {}}
          counter="2 of 280"
        />
        <TextField
          label="Search people"
          hideLabel
          value=""
          onChange={() => {}}
        />
      </>
    );
    expect(screen.getByLabelText(/Note/).tagName).toBe("TEXTAREA");
    expect(screen.getByText("2 of 280")).toBeInTheDocument();
    expect(screen.getByLabelText("Search people")).toBeInTheDocument();
  });
  it("calls onEnter from an input", () => {
    const enter = vi.fn();
    render(
      <TextField label="Tag" value="vip" onChange={() => {}} onEnter={enter} />
    );
    fireEvent.keyDown(screen.getByLabelText("Tag"), { key: "Enter" });
    expect(enter).toHaveBeenCalledWith("vip");
  });
});

describe("labels, status and the tracker", () => {
  it("draws a section label as a heading with its value", () => {
    render(<SectionLabel trail="3 new">Requests</SectionLabel>);
    expect(
      screen.getByRole("heading", { name: "Requests" })
    ).toBeInTheDocument();
    expect(screen.getByText("3 new")).toBeInTheDocument();
  });
  it("always puts words beside a status colour", () => {
    const { container } = render(
      <>
        <StatusLine tone="paid">Deposit paid</StatusLine>
        <StatusChip tone="waiting">Balance due</StatusChip>
      </>
    );
    expect(screen.getByText("Deposit paid")).toBeInTheDocument();
    expect(screen.getByText("Balance due")).toBeInTheDocument();
    const dots = container.querySelectorAll(".tf-dot");
    expect(dots).toHaveLength(2);
    dots.forEach(dot => expect(dot).toHaveAttribute("aria-hidden", "true"));
    expect(dots[0]).toHaveClass("tf-dot--paid");
    expect(dots[1]).toHaveClass("tf-dot--waiting");
  });
  it("says which steps are done, now and to come", () => {
    render(
      <Steps
        label="Booking progress"
        labels={["Send your idea", "Quote", "Pay the deposit"]}
        subs={[null, "$800", null]}
        current={1}
      />
    );
    const list = screen.getByRole("list", { name: "Booking progress" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map(i => i.textContent)).toEqual([
      "Send your idea, done",
      "Quote$800, now",
      "Pay the deposit, to come",
    ]);
    expect(items[1]).toHaveAttribute("aria-current", "step");
    expect(items[0]).not.toHaveAttribute("aria-current");
    expect(list).not.toHaveClass("is-complete");
  });
  it("turns complete when every step is done", () => {
    render(<Steps labels={["A", "B"]} current={2} />);
    expect(screen.getByRole("list", { name: "Progress" })).toHaveClass(
      "is-complete"
    );
  });
});

describe("Row, KV and CopyButton", () => {
  it("is a button only when it can be tapped", () => {
    const tap = vi.fn();
    const { rerender } = render(<Row title="Payouts" sub="Next on Friday" />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(
      <Row title="Payouts" sub="Next on Friday" chevron onClick={tap} />
    );
    fireEvent.click(screen.getByRole("button", { name: /Payouts/ }));
    expect(tap).toHaveBeenCalledTimes(1);
  });
  it("lays a money line out as label then value", () => {
    render(<KV label="Booking fee" value="$6.80" total />);
    expect(screen.getByText("Booking fee").nextSibling).toHaveTextContent(
      "$6.80"
    );
  });
  it("says Copied only after the clipboard takes the text", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(
      <CopyButton text="https://tattoi.app/hartley-ink">Copy link</CopyButton>
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith("https://tattoi.app/hartley-ink");
    expect(await screen.findByText("Copied")).toBeInTheDocument();
  });
  it("says so when the copy fails", async () => {
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    render(<CopyButton text="x">Copy link</CopyButton>);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(await screen.findByText("Could not copy")).toBeInTheDocument();
  });
});
