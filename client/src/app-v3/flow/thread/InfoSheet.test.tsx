import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGING_BLOCKED, REPORT_THANKS } from "@shared/safety";

const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  fail: {} as Record<string, string>,
  /** What safety.myReports answers, and every input it was asked with while enabled. */
  myReports: [] as any[],
  /** While true, safety.myReports has not answered yet. */
  pending: false,
  asked: [] as any[],
  invalidated: 0,
  practice: null as null | Record<string, unknown>,
  /** What offers.list answers: whether offers are switched on; null while it has not answered. */
  offersOn: true as boolean | null,
  /** artistSettings.quoteHoldHours as the artist's settings answer it. */
  holdHours: null as number | null,
}));
vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => m.practice,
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
      useUtils: () => ({
        safety: {
          myReports: {
            invalidate: async () => {
              m.invalidated += 1;
            },
          },
        },
      }),
      // the artist's shared wallpaper on the client's side (tested in design/wallpaper.test.ts)
      artistSettings: {
        getPublicByArtistId: {
          useQuery: () => ({ data: { wallpaper: null } }),
        },
        get: {
          useQuery: () => ({ data: { quoteHoldHours: m.holdHours } }),
        },
      },
      offers: {
        list: {
          useQuery: (_: unknown, options: { enabled?: boolean } = {}) => ({
            data:
              options.enabled === false || m.offersOn === null
                ? undefined
                : { enabled: m.offersOn, campaigns: [] },
            isError: false,
          }),
        },
      },
      safety: {
        myReports: {
          useQuery: (input: any, options: { enabled?: boolean } = {}) => {
            if (options.enabled === false)
              return { data: undefined, isSuccess: false, isError: false };
            m.asked.push(input);
            if (m.pending)
              return { data: undefined, isSuccess: false, isError: false };
            return { data: m.myReports, isSuccess: true, isError: false };
          },
        },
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
  m.myReports = [];
  m.pending = false;
  m.asked = [];
  m.invalidated = 0;
  m.holdHours = null;
  m.offersOn = true;
  m.practice = null;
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
    // the one rule for alerts, booking changes included
    expect(
      screen.getByText(
        /Neither of you gets alerts from the other, even when a booking is made, moved or cancelled\. Those changes still show on the booking/
      )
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

  it("offers no promo while offers are switched off, or before that is known", () => {
    const tools = { onQuote: () => {}, onPromo: () => {} };
    m.offersOn = false;
    sheet({ side: "artist", tools });
    expect(screen.getByRole("button", { name: "Book in" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Create promo" })).toBeNull();
    cleanup();
    m.offersOn = null;
    sheet({ side: "artist", tools });
    expect(screen.queryByRole("button", { name: "Create promo" })).toBeNull();
    cleanup();
    m.offersOn = true;
    sheet({ side: "artist", tools });
    expect(screen.getByRole("button", { name: "Create promo" })).toBeEnabled();
  });

  it("says what a quote does to its dates by the artist's own hold setting", () => {
    sheet({ side: "artist", tools: { onQuote: () => {} } });
    expect(
      screen.getByText("A quote holds no dates until the deposit is paid.")
    ).toBeInTheDocument();
    cleanup();
    m.holdHours = 48;
    sheet({ side: "artist", tools: { onQuote: () => {} } });
    expect(
      screen.getByText(
        "A quote holds its dates for 48 hours. If the deposit is not paid by then, the dates are free again."
      )
    ).toBeInTheDocument();
  });

  it("remembers a report of this conversation after a reload, without saying what was done", () => {
    m.myReports = [
      {
        id: 3,
        conversationId: 102,
        messageId: null,
        reason: "scam",
        createdAt: "2026-12-18T23:05:00.000Z",
        reviewed: false,
      },
    ];
    sheet();
    expect(m.asked[0]).toEqual({ conversationId: 102 });
    expect(screen.getByRole("note")).toHaveTextContent(
      "You reported this conversation earlier. We review reports within 24 hours."
    );
    // a new report is still possible, and the form says the same
    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    expect(screen.getByRole("note")).toHaveTextContent(
      "You reported this conversation earlier (scam or fraud)"
    );
    expect(
      screen.getByRole("button", { name: "Send report" })
    ).toBeInTheDocument();
  });

  it("says a reviewed report was reviewed, and only that", () => {
    m.myReports = [
      {
        id: 4,
        conversationId: 102,
        messageId: 7,
        reason: "harassment",
        createdAt: "2026-12-18T23:05:00.000Z",
        reviewed: true,
      },
    ];
    sheet();
    expect(screen.getByRole("note")).toHaveTextContent(
      "You reported a message in this conversation earlier. We have reviewed your report."
    );
    // a message report is not this conversation's report in the form
    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("says nothing when the caller has not reported here", () => {
    sheet();
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.queryByText(/reported/)).toBeNull();
  });

  it("asks nothing in practice, where there is no server", () => {
    m.practice = { exit: () => {}, simulate: () => {} };
    m.myReports = [
      {
        id: 3,
        conversationId: 102,
        messageId: null,
        reason: "scam",
        createdAt: null,
        reviewed: false,
      },
    ];
    sheet();
    expect(m.asked).toEqual([]);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("reads the caller's reports again after a new one is sent", async () => {
    sheet();
    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    fireEvent.click(screen.getByRole("button", { name: "Scam or fraud" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    });
    expect(m.invalidated).toBe(1);
  });

  it("never moves the reasons when the earlier report comes in after the form opens", () => {
    m.pending = true;
    const choices = [{ messageId: 7, text: "You owe me" }];
    const view = render(
      <ReportSheet conversationId={102} choices={choices} onClose={() => {}} />
    );
    expect(screen.queryByRole("note")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Scam or fraud" }));
    // the answer comes in while the person is choosing
    m.pending = false;
    m.myReports = [
      {
        id: 5,
        conversationId: 102,
        messageId: 7,
        reason: "harassment",
        createdAt: "2026-12-18T23:05:00.000Z",
        reviewed: false,
      },
    ];
    view.rerender(
      <ReportSheet conversationId={102} choices={choices} onClose={() => {}} />
    );
    const note = screen.getByRole("note");
    expect(note).toHaveTextContent(
      "You reported this message earlier (harassment or bullying)"
    );
    // below the buttons, so nothing above it moved
    const chip = screen.getByRole("button", { name: "Scam or fraud" });
    const send = screen.getByRole("button", { name: "Send report" });
    expect(
      chip.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      send.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(chip).toHaveAttribute("aria-pressed", "true");
  });

  it("puts an earlier report known at opening above the reasons", () => {
    m.myReports = [
      {
        id: 5,
        conversationId: 102,
        messageId: 7,
        reason: "harassment",
        createdAt: "2026-12-18T23:05:00.000Z",
        reviewed: false,
      },
    ];
    render(
      <ReportSheet
        conversationId={102}
        choices={[{ messageId: 7, text: "You owe me" }]}
        onClose={() => {}}
      />
    );
    const note = screen.getByRole("note");
    const chip = screen.getByRole("button", { name: "Scam or fraud" });
    expect(
      chip.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_PRECEDING
    ).toBeTruthy();
  });

  it("reads the server's answer once per opening, so a new report adds no note to the same form", async () => {
    sheet();
    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    expect(screen.queryByRole("note")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Scam or fraud" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    });
    // the refetch now has the report just sent
    m.myReports = [
      {
        id: 6,
        conversationId: 102,
        messageId: null,
        reason: "scam",
        createdAt: "2026-12-19T01:00:00.000Z",
        reviewed: false,
      },
    ];
    fireEvent.click(
      screen.getByRole("button", { name: "Report something else" })
    );
    expect(
      screen.getByRole("button", { name: "Send report" })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/You reported this conversation earlier \(/)
    ).toBeNull();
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
