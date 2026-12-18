import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGING_BLOCKED, REPORT_THANKS } from "@shared/safety";

const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  fail: {} as Record<string, string>,
}));
vi.mock("@/lib/trpc", () => {
  const { useState } = require("react");
  const mutation = (path: string) => ({
    useMutation: (options: { onSuccess?: () => void } = {}) => {
      const [state, set] = useState({
        isPending: false,
        error: null as null | Error,
        isSuccess: false,
      });
      const run = async (input: any) => {
        m.calls.push({ path, input });
        if (m.fail[path]) {
          const error = new Error(m.fail[path]);
          set({ isPending: false, error, isSuccess: false });
          throw error;
        }
        set({ isPending: false, error: null, isSuccess: true });
        options.onSuccess?.();
        return { ok: true };
      };
      return {
        ...state,
        reset: () => {},
        mutateAsync: run,
        mutate: (input: any) => void run(input).catch(() => {}),
      };
    },
  });
  return {
    trpc: {
      safety: {
        report: mutation("safety.report"),
        block: mutation("safety.block"),
        unblock: mutation("safety.unblock"),
      },
    },
  };
});

import { ToastHost, resetToasts } from "../Toast";
import { Composer } from "./Composer";
import { InfoSheet, type InfoSheetProps } from "./InfoSheet";
import { ReportSheet, resetSentReports } from "./ReportForm";

const pin = {
  text: "Thu 24 Dec, 10:00 am, sitting 1 of 2",
  tone: null,
  calendar: true,
  sessionId: 9,
};
function sheet(props: Partial<InfoSheetProps> = {}) {
  const onBlockChange = vi.fn();
  render(
    <>
      <InfoSheet
        open
        onClose={() => {}}
        conversationId={102}
        side="client"
        name="Kai Nakamura"
        otherUserId="artist-kai"
        pin={pin}
        bookingHref="/projects/102"
        blockedByMe={false}
        messagingBlocked={false}
        onBlockChange={onBlockChange}
        {...props}
      />
      <ToastHost />
    </>
  );
  return { onBlockChange };
}

beforeEach(() => {
  m.calls = [];
  m.fail = {};
  resetSentReports();
});
afterEach(() => {
  act(() => resetToasts());
});

describe("the info sheet", () => {
  it("reports with the reasons the Terms promise, and says thanks", async () => {
    sheet();
    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    const send = screen.getByRole("button", { name: "Send report" });
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Scam or fraud" }));
    fireEvent.change(screen.getByLabelText("Details (optional)"), {
      target: { value: "  asked me to pay by bank transfer  " },
    });
    await act(async () => {
      fireEvent.click(send);
    });
    expect(m.calls).toEqual([
      {
        path: "safety.report",
        input: {
          conversationId: 102,
          reason: "scam",
          details: "asked me to pay by bank transfer",
        },
      },
    ]);
    expect(screen.getByText(REPORT_THANKS)).toBeInTheDocument();
  });

  it("lets a second report be sent after the first, in the same opening or the next", async () => {
    const view = render(
      <ReportSheet
        conversationId={102}
        choices={[{ messageId: 7, text: "You owe me" }]}
        onClose={() => {}}
      />
    );
    const send = async (reason: string) => {
      fireEvent.click(screen.getByRole("button", { name: reason }));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      });
    };
    await send("Harassment or bullying");
    expect(screen.getByText(REPORT_THANKS)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Report something else" })
    );
    await send("Scam or fraud");
    // closed, then opened again on the same message: a fresh form, with a note
    view.rerender(
      <ReportSheet conversationId={102} choices={null} onClose={() => {}} />
    );
    view.rerender(
      <ReportSheet
        conversationId={102}
        choices={[{ messageId: 7, text: "You owe me" }]}
        onClose={() => {}}
      />
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      "You reported this message earlier (scam or fraud)"
    );
    await send("Something else");
    expect(m.calls.map(c => c.input)).toEqual([
      { conversationId: 102, messageId: 7, reason: "harassment" },
      { conversationId: 102, messageId: 7, reason: "scam" },
      { conversationId: 102, messageId: 7, reason: "other" },
    ]);
  });

  it("shows the server's refusal and keeps the form", async () => {
    m.fail["safety.report"] = "You have sent 10 reports in the last 24 hours.";
    sheet();
    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Harassment or bullying" })
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent("10 reports");
    expect(
      screen.getByRole("button", { name: "Send report" })
    ).toBeInTheDocument();
  });

  it("explains a block before it is made, then offers Undo", async () => {
    const { onBlockChange } = sheet();
    fireEvent.click(screen.getByRole("button", { name: "Block Kai" }));
    expect(
      screen.getByText(/They are not told that you blocked them/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Blocking does not cancel or hide existing bookings/)
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Block Kai" }));
    });
    expect(m.calls).toEqual([
      { path: "safety.block", input: { userId: "artist-kai" } },
    ]);
    expect(onBlockChange).toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(m.calls.at(-1)).toEqual({
      path: "safety.unblock",
      input: { userId: "artist-kai" },
    });
  });

  it("never says who blocked whom", () => {
    sheet({ messagingBlocked: true });
    expect(screen.getByText(new RegExp(MESSAGING_BLOCKED))).toBeInTheDocument();
    expect(screen.queryByText(/paused/)).toBeNull();
  });

  it("gives the artist their tools, off while messaging is off", () => {
    const onQuote = vi.fn();
    sheet({
      side: "artist",
      tools: { onQuote, onPromo: () => {} },
      messagingBlocked: true,
      blockedByMe: true,
    });
    expect(screen.getByRole("button", { name: "Book in" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Create promo" })).toBeDisabled();
    expect(screen.getByText(/Unblock Kai to book them in/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unblock Kai" })).toBeEnabled();
  });

  it("keeps the names the practice guides look for", () => {
    sheet({ side: "artist", tools: { onQuote: () => {} } });
    expect(screen.getByRole("button", { name: /^Book in$/ })).toBeEnabled();
  });
});

describe("the composer", () => {
  function composer(props: Partial<Parameters<typeof Composer>[0]> = {}) {
    const onSend = vi.fn();
    const onChange = vi.fn();
    const view = render(
      <Composer
        id={1}
        name="Mia"
        value=""
        onChange={onChange}
        onSend={onSend}
        sending={false}
        onPhoto={() => {}}
        uploading={false}
        replies={["Thanks", "Is the date flexible?"]}
        messagingBlocked={false}
        blockedByMe={false}
        {...props}
      />
    );
    return { onSend, onChange, ...view };
  }
  it("puts quick words in the box and never sends them on their own", () => {
    const { onSend, onChange } = composer();
    fireEvent.click(
      screen.getByRole("button", { name: "Is the date flexible?" })
    );
    expect(onChange).toHaveBeenCalledWith("Is the date flexible?");
    expect(onSend).not.toHaveBeenCalled();
  });
  it("sends with Enter, keeps Shift+Enter for a new line, and only with words", () => {
    const { onSend, rerender } = composer();
    const box = screen.getByLabelText("Message");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    rerender(
      <Composer
        id={1}
        name="Mia"
        value="Hello"
        onChange={() => {}}
        onSend={onSend}
        sending={false}
        onPhoto={() => {}}
        uploading={false}
        replies={[]}
        messagingBlocked={false}
        blockedByMe={false}
      />
    );
    fireEvent.keyDown(screen.getByLabelText("Message"), {
      key: "Enter",
      shiftKey: true,
    });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText("Message"), { key: "Enter" });
    expect(onSend).toHaveBeenCalledTimes(1);
  });
  it("is the message box the practice guides look for, and keeps a long message whole", () => {
    const long = "a".repeat(5000);
    const { onChange } = composer();
    const box = screen.getByRole("textbox", { name: /^Message$/ });
    expect(box).toHaveAttribute("placeholder", "Write a message…");
    expect(box).toHaveAccessibleDescription("To Mia");
    expect(box).not.toHaveAttribute("maxLength");
    fireEvent.change(box, { target: { value: long } });
    expect(onChange).toHaveBeenCalledWith(long);
  });
  it("is a calm card while messaging is off, in the app's own words", () => {
    composer({ messagingBlocked: true });
    expect(screen.getByRole("status")).toHaveTextContent(MESSAGING_BLOCKED);
    expect(screen.queryByLabelText("Message Mia")).toBeNull();
  });
});
