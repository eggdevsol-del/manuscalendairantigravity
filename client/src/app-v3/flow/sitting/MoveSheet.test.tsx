import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  answers: [] as ((input: any) => unknown)[],
  rows: [] as Record<string, unknown>[],
  refetch: vi.fn(),
  calError: null as Error | null,
  /** Starts the server would take; null: every quarter hour, so the rules here decide. */
  serverStarts: null as number[] | null,
  serverBusy: [] as any[],
  serverError: null as any,
  freeInputs: [] as any[],
  freeRefetch: vi.fn(),
  /** What reschedules.resolve answers with; a thrown error refuses. */
  resolveAnswer: null as null | (() => unknown),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "mara", role: "artist" } }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useQueries: (build: any) =>
      build({
        appointments: {
          freeSlots: (input: any, opts: any) => ({ input, opts }),
        },
      }).map(({ input, opts }: any) => {
        if (opts?.enabled === false || m.serverError)
          return {
            data: undefined,
            error: opts?.enabled === false ? null : m.serverError,
            dataUpdatedAt: 0,
            isLoading: false,
            refetch: m.freeRefetch,
          };
        m.freeInputs.push(input);
        const slots: { start: string; end: string }[] = [];
        for (let t = +input.from; t < +input.to; t += 15 * 60000)
          if (!m.serverStarts || m.serverStarts.includes(t))
            slots.push({
              start: new Date(t).toISOString(),
              end: new Date(t + input.minutes * 60000).toISOString(),
            });
        return {
          data: {
            timeZone: "Australia/Brisbane",
            slots,
            busy: m.serverBusy,
          },
          error: null,
          dataUpdatedAt: 1,
          isLoading: false,
          refetch: m.freeRefetch,
        };
      }),
    reschedules: {
      resolve: {
        useMutation: () => ({
          mutateAsync: async (input: unknown) => {
            m.calls.push({ path: "reschedules.resolve", input });
            return m.resolveAnswer
              ? m.resolveAnswer()
              : { status: "withdrawn" };
          },
        }),
      },
    },
    appointments: {
      getArtistCalendar: {
        useQuery: () => ({
          data: m.calError ? undefined : m.rows,
          error: m.calError,
          refetch: m.refetch,
        }),
      },
      reschedule: {
        useMutation: () => ({
          mutateAsync: async (input: unknown) => {
            m.calls.push({ path: "appointments.reschedule", input });
            const answer = m.answers.shift();
            return answer
              ? answer(input)
              : { success: true, requiresApproval: false };
          },
        }),
      },
    },
  },
}));

vi.mock("../calendar/CalendarPick", () => ({
  CalendarPick: ({
    open,
    onPick,
  }: {
    open: boolean;
    onPick: (t: number) => void;
  }) =>
    open ? (
      <button type="button" onClick={() => onPick(Date.UTC(2027, 1, 17, 3))}>
        Wed 17 Feb, 1:00 pm
      </button>
    ) : null,
}));

import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import { MoveSheet, pendingMoveOf } from "./MoveSheet";
import { readSitting } from "./sittingData";
import type { SittingData } from "./useSitting";

const zone = "Australia/Brisbane";
// Brisbane is UTC+10 all year
const bne = (day: number, h: number, m = 0) =>
  Date.UTC(2027, 1, day, h - 10, m);
const db = (t: number) =>
  new Date(t).toISOString().slice(0, 19).replace("T", " ");
const iso = (t: number) => new Date(t).toISOString();
// Monday to Friday, 9:00 am to 5:00 pm. The sitting is three hours on Thursday 4 February.
const week = (breaks: Record<string, { start: string; end: string }[]> = {}) =>
  JSON.stringify(
    Object.fromEntries(
      ["monday", "tuesday", "wednesday", "thursday", "friday"].map(d => [
        d,
        {
          enabled: true,
          start: "09:00",
          end: "17:00",
          type: "work",
          breaks: breaks[d] ?? [],
        },
      ])
    )
  );
const workSchedule = week();
const hana = {
  id: 1,
  conversationId: 11,
  clientName: "Hana Sato",
  projectName: "Half sleeve",
  startTime: db(bne(4, 9)),
  endTime: db(bne(4, 12)),
  status: "confirmed",
  timeZone: zone,
  totalExpectedAmountCents: 60000,
  totalPaidAmountCents: 15000,
  remainingBalanceCents: 45000,
};
const now = bne(2, 9);
const refresh = vi.fn(async () => {});
const retry = vi.fn();
interface Setup {
  row?: Record<string, unknown>;
  at?: number;
  schedule?: string;
  timeZone?: string;
  settingsError?: Error;
}
function data(o: Setup = {}): SittingData {
  const at = o.at ?? now;
  const timeZone = o.timeZone ?? zone;
  return {
    view: readSitting({ id: 1, row: o.row ?? hana, now: at })!,
    load: "ready",
    now: at,
    summary: null,
    summaryLoading: false,
    dayRows: m.rows,
    settings: o.settingsError
      ? undefined
      : {
          workSchedule: o.schedule ?? workSchedule,
          timeZone,
          subscriptionTier: "free",
        },
    tier: "free",
    artistZone: timeZone,
    error: null,
    settingsError: o.settingsError ?? null,
    refresh,
    retry,
  } as unknown as SittingData;
}
const onClose = vi.fn();
function mount(o: Setup = {}) {
  const location = memoryLocation({ path: "/calendar" });
  return render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <div className="tf-root">
        <ToastHost />
        <MoveSheet open data={data(o)} onClose={onClose} />
      </div>
    </Router>
  );
}
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};
const slide = (name: RegExp) =>
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });
const send = async () => {
  await act(async () => {
    vi.advanceTimersByTime(UNDO_MS + 50);
  });
  await settle();
};
const typeTime = (date: string, time: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Type a time" }));
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: date } });
  fireEvent.change(screen.getByLabelText("Start time"), {
    target: { value: time },
  });
  fireEvent.click(screen.getByRole("button", { name: "Use this time" }));
};
const sent = () => m.calls.map(c => c.input);
const result = () => document.querySelector(".tf-sit-result");
const pressed = () =>
  within(screen.getByRole("group", { name: /^Free times of/ }))
    .getAllByRole("button")
    .filter(b => b.getAttribute("aria-pressed") === "true");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  m.calls = [];
  m.answers = [];
  // Friday is fully booked
  m.rows = [
    hana,
    {
      id: 2,
      startTime: db(bne(5, 9)),
      endTime: db(bne(5, 17)),
      status: "confirmed",
    },
  ];
  m.refetch.mockClear();
  m.calError = null;
  m.serverStarts = null;
  m.serverBusy = [];
  m.serverError = null;
  m.freeInputs = [];
  m.freeRefetch.mockClear();
  m.resolveAnswer = null;
  retry.mockClear();
  refresh.mockClear();
  onClose.mockClear();
});
afterEach(() => {
  resetHeld();
  resetToasts();
  vi.useRealTimers();
});

describe("Move", () => {
  it("offers only free times inside the working hours, a day away first, and holds the move for Undo", async () => {
    mount();
    const group = screen.getByRole("group", { name: "Free times of 3 h" });
    // Friday is full and the weekend is closed: nothing is offered there
    expect(group).not.toHaveTextContent("Fri 5 Feb");
    expect(group).not.toHaveTextContent("Sat");
    expect(within(group).queryAllByText("9:00 am").length).toBeGreaterThan(0);
    expect(pressed()).toHaveLength(1);

    slide(/Slide to move to/);
    expect(m.calls).toEqual([]);
    await send();
    expect(sent()).toHaveLength(1);
    const input = sent()[0];
    expect(+new Date(input.newEndTime) - +new Date(input.newStartTime)).toBe(
      3 * 3600000
    );
    expect(+new Date(input.newStartTime)).toBeGreaterThanOrEqual(
      now + 24 * 3600000
    );
    expect(input).toMatchObject({
      appointmentId: 1,
      allowOutsideOfferDates: false,
      requestApproval: false,
      confirmedOutsideHours: [],
    });
    expect(result()).toHaveTextContent("Moved");
    expect(refresh).toHaveBeenCalled();
  });

  it("takes a time picked on the calendar, shown on its own day as your pick", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Other day" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Wed 17 Feb, 1:00 pm" })
    );
    const group = screen.getByRole("group", { name: "Free times of 3 h" });
    expect(group).toHaveTextContent("Wed 17 FebYour pick");
    expect(pressed().map(b => b.textContent)).toEqual(["1:00 pm"]);
    slide(/Slide to move to Wed 17 Feb, 1:00 pm/);
    await send();
    expect(sent()[0]).toMatchObject({
      newStartTime: iso(bne(17, 13)),
      newEndTime: iso(bne(17, 16)),
      confirmedOutsideHours: [],
    });
  });

  it("sends nothing when the move is undone", async () => {
    mount();
    slide(/Slide to move to/);
    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    await send();
    expect(m.calls).toEqual([]);
  });

  it("blocks the time it is booked for now", () => {
    mount();
    typeTime("2027-02-04", "09:00");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "That is when it is booked now"
    );
  });

  it("refuses a typed time another booking holds, even outside hours", () => {
    mount();
    typeTime("2027-02-05", "15:00");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This time is already booked"
    );
  });

  it("asks before moving past closing, then sends that time's confirmation", async () => {
    mount();
    typeTime("2027-02-04", "15:00");
    expect(screen.getByRole("note")).toHaveTextContent(
      "Thu 4 Feb, 3:00 pm: Ends 1 h after you close at 5:00 pm."
    );
    slide(/Slide to move anyway/);
    await send();
    expect(sent()[0]).toMatchObject({
      newStartTime: iso(bne(4, 15)),
      newEndTime: iso(bne(4, 18)),
      confirmedOutsideHours: [`${iso(bne(4, 15))}/${iso(bne(4, 18))}`],
    });
  });

  it("asks again for a new time, and sends only the new time's confirmation", async () => {
    mount();
    typeTime("2027-02-04", "15:00");
    fireEvent.change(screen.getByLabelText("Start time"), {
      target: { value: "15:30" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Use this time" }));
    expect(screen.getByRole("note")).toHaveTextContent("3:30 pm");
    slide(/Slide to move anyway/);
    await send();
    expect(sent()[0].confirmedOutsideHours).toEqual([
      `${iso(bne(4, 15, 30))}/${iso(bne(4, 18, 30))}`,
    ]);
  });

  it("shows the same warning when the server refuses a time the sheet thought was inside hours", async () => {
    m.answers.push(input => {
      const issue = {
        key: `${input.newStartTime}/${input.newEndTime}`,
        startsAt: input.newStartTime,
        endsAt: input.newEndTime,
        timeZone: zone,
        day: "Monday",
        reason: "closed",
        dayType: "off",
        minutesBefore: 0,
        minutesAfter: 0,
        opensAt: null,
        closesAt: null,
        breakStart: null,
        breakEnd: null,
        pastMidnight: false,
      };
      throw Object.assign(new Error("Outside your hours"), {
        data: { outsideHours: [issue] },
      });
    });
    mount();
    slide(/Slide to move to/);
    await send();
    expect(screen.getByRole("note")).toHaveTextContent("closed on");
    slide(/Slide to move anyway/);
    await send();
    expect(sent()).toHaveLength(2);
    expect(sent()[1].confirmedOutsideHours).toEqual([
      `${sent()[1].newStartTime}/${sent()[1].newEndTime}`,
    ]);
  });

  it("offers fresh times when someone else has just taken the chosen one", async () => {
    m.answers.push(() => {
      throw new Error("This time is already booked.");
    });
    mount();
    slide(/Slide to move to/);
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This time is already booked. Here are the free times now."
    );
    expect(m.refetch).toHaveBeenCalled();
    expect(m.freeRefetch).toHaveBeenCalled();
    expect(screen.queryByText("Moved")).toBeNull();
  });

  it("shows the server's words when a move request or an offer holds the time, and reads the free times again", async () => {
    m.answers.push(() => {
      throw new Error(
        "This time is held for a move request until Wed 3 Feb, 3:00 pm."
      );
    });
    mount();
    slide(/Slide to move to/);
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This time is held for a move request until Wed 3 Feb, 3:00 pm. Here are the free times now."
    );
    expect(m.freeRefetch).toHaveBeenCalled();
    expect(pressed()).toHaveLength(1);
  });

  it("suggests only the starts the server returned, asked for without the sitting being moved", () => {
    m.serverStarts = [bne(9, 13), bne(10, 9)];
    mount();
    const group = screen.getByRole("group", { name: "Free times of 3 h" });
    expect(
      within(group)
        .getAllByRole("button")
        .map(b => b.textContent)
    ).toEqual(["1:00 pm", "9:00 am"]);
    // each time says its day to a screen reader: the visible day label sits beside the times
    const names = within(group)
      .getAllByRole("button")
      .map(b => b.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(names.length);
    expect(names.every(n => /, (1:00 pm|9:00 am)$/.test(n ?? ""))).toBe(true);
    expect(m.freeInputs[0]).toMatchObject({
      minutes: 180,
      excludeAppointmentId: 1,
    });
    expect(
      m.freeInputs.every(
        (q: any) => +q.to - +q.from <= 56 * 24 * 3600000 + 3600000
      )
    ).toBe(true);
  });

  it("keeps a time the server holds out of the suggestions", () => {
    // a move request holds Monday 8 February, 9:00 am to noon
    m.serverBusy = [
      {
        kind: "hold",
        appointmentId: 5,
        start: iso(bne(8, 9)),
        end: iso(bne(8, 12)),
        expiresAt: iso(bne(3, 9)),
      },
    ];
    m.serverStarts = [bne(8, 9), bne(8, 13), bne(9, 9)];
    mount();
    const group = screen.getByRole("group", { name: "Free times of 3 h" });
    expect(
      within(group)
        .getAllByRole("button")
        .map(b => b.textContent)
    ).toEqual(["1:00 pm", "9:00 am"]);
  });

  it("still suggests times from the calendar and hours when the server cannot say, and checks again", async () => {
    // the practice preview answers this way for a read it does not know
    m.serverError = {
      message: "This control is not connected to practice",
      data: { code: "BAD_REQUEST" },
    };
    mount();
    expect(
      screen.queryByText("Your free times could not be loaded.")
    ).toBeNull();
    const group = screen.getByRole("group", { name: "Free times of 3 h" });
    // the rules here still hold: Friday is full and the weekend is closed
    expect(group).not.toHaveTextContent("Fri 5 Feb");
    expect(group).not.toHaveTextContent("Sat");
    expect(within(group).queryAllByText("9:00 am").length).toBeGreaterThan(0);
    expect(pressed()).toHaveLength(1);
    expect(screen.getByText(/Held times could not be checked/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(m.freeRefetch).toHaveBeenCalled();
    // the move can still be made; the server checks it when it is sent
    slide(/Slide to move to/);
    await send();
    expect(sent()).toHaveLength(1);
  });

  it("still lets a time be typed when the server has no working hours to judge by", () => {
    m.serverError = {
      message: "Set your working hours first",
      data: { code: "PRECONDITION_FAILED" },
    };
    mount({ schedule: "{}" });
    expect(
      screen.queryByText("Your free times could not be loaded.")
    ).toBeNull();
    expect(
      screen.getByText(/your working hours may not be set up/)
    ).toBeTruthy();
  });

  it("asks the client to approve when the move takes a promotion away, then sends the request", async () => {
    m.answers.push(() => ({
      success: false,
      requiresApproval: true,
      terms: {
        oldEstimateCents: 60000,
        estimateCents: 72000,
        paidCents: 15000,
        remainingCents: 57000,
      },
    }));
    m.answers.push(() => ({
      success: true,
      requiresApproval: true,
      requestId: 4,
    }));
    mount();
    slide(/Slide to move to/);
    await send();
    // the first slide only asked: nothing moved, and the words say so
    expect(document.querySelector(".tf-toasts")).toHaveTextContent(
      "Not moved. Hana needs to approve the new price first"
    );
    expect(result()).toBeNull();
    const panel = screen.getByRole("group", { name: "Client approval needed" });
    expect(panel).toHaveFocus();
    expect(panel).toHaveTextContent("A$720.00 instead of A$600.00");
    expect(panel).toHaveTextContent("held for up to 24 hours");
    slide(/Slide to send to Hana to approve/);
    await send();
    expect(sent()[1]).toMatchObject({
      requestApproval: true,
      allowOutsideOfferDates: false,
    });
    expect(result()).toHaveTextContent("Sent to Hana to approve");
    expect(result()).toHaveTextContent("stays where it is until Hana accepts");
  });

  it("can keep the promotion and move straight away instead", async () => {
    m.answers.push(() => ({
      success: false,
      requiresApproval: true,
      terms: {
        oldEstimateCents: 60000,
        estimateCents: 72000,
        paidCents: 15000,
        remainingCents: 57000,
      },
    }));
    mount();
    slide(/Slide to move to/);
    await send();
    fireEvent.click(screen.getByRole("switch"));
    slide(/Slide to move, keep the promotion/);
    await send();
    expect(sent()[1]).toMatchObject({
      requestApproval: false,
      allowOutsideOfferDates: true,
    });
  });

  it("says the last proposed time is still waiting for the client, and links to the thread", async () => {
    m.answers.push(() => {
      throw new Error(
        "A reschedule request is already awaiting the client. Withdraw it before sending another."
      );
    });
    mount();
    slide(/Slide to move to/);
    await send();
    const notice = screen
      .getByText("Hana has not answered yet")
      .closest(".tf-sit-notice") as HTMLElement;
    expect(notice).toHaveTextContent(
      "The last time you proposed is still waiting for Hana"
    );
    expect(
      within(notice).getByRole("link", { name: /Message Hana/ })
    ).toHaveAttribute("href", "/chat/11");
    expect(result()).toBeNull();
  });

  it("says when the artist's hours could not be loaded, and tries again", () => {
    mount({ settingsError: new Error("Network down") });
    expect(
      screen.getByText("Your free times could not be loaded.")
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: /^Pick a time first/ })
    ).toBeDisabled();
  });

  it("says when the calendar could not be loaded, and tries both again", () => {
    m.calError = new Error("Network down");
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(m.refetch).toHaveBeenCalled();
    expect(retry).toHaveBeenCalled();
  });
});

const clock = (label: string) => {
  const [, h, min, half] = /^(\d+):(\d+) (am|pm)$/.exec(label)!;
  return ((Number(h) % 12) + (half === "pm" ? 12 : 0)) * 60 + Number(min);
};

describe("Move, around breaks and time zones", () => {
  it("never suggests a time that runs into a break, and warns about a typed one", () => {
    // a half-hour break at noon on Thursdays
    mount({ schedule: week({ thursday: [{ start: "12:00", end: "12:30" }] }) });
    const group = screen.getByRole("group", { name: "Free times of 3 h" });
    const thursdays = within(group)
      .getAllByText(/^Thu /)
      .map(label => label.closest(".tf-sit-slot-day") as HTMLElement);
    expect(thursdays.length).toBeGreaterThan(0);
    for (const day of thursdays)
      for (const chip of within(day).getAllByRole("button")) {
        const from = clock(chip.textContent!);
        // three hours from `from` must sit wholly before noon or wholly after 12:30
        expect(from + 180 <= 12 * 60 || from >= 12 * 60 + 30).toBe(true);
      }
    typeTime("2027-02-11", "10:00");
    expect(screen.getByRole("note")).toHaveTextContent(
      "Overlaps your break from 12:00 pm to 12:30 pm"
    );
    expect(
      screen.getByRole("button", { name: /Slide to move anyway/ })
    ).toBeTruthy();
  });

  describe("a sitting in Perth, on a device on UTC", () => {
    const tz = process.env.TZ;
    beforeEach(() => {
      process.env.TZ = "UTC";
    });
    afterEach(() => {
      process.env.TZ = tz;
    });
    // Perth is UTC+8 all year, two hours behind Brisbane
    const per = (day: number, h: number, min = 0) =>
      Date.UTC(2027, 1, day, h - 8, min);
    const perth = "Australia/Perth";

    it("offers and sends times on Perth's working hours", async () => {
      const at = per(2, 9);
      vi.setSystemTime(at);
      m.rows = [];
      mount({
        at,
        timeZone: perth,
        row: {
          ...hana,
          startTime: db(per(4, 9)),
          endTime: db(per(4, 12)),
          timeZone: perth,
        },
      });
      const group = screen.getByRole("group", { name: "Free times of 3 h" });
      const labels = within(group)
        .getAllByRole("button")
        .map(b => clock(b.textContent!));
      // 9:00 am to 2:00 pm starts in Perth; read in Brisbane or UTC they would be other hours
      for (const from of labels) {
        expect(from).toBeGreaterThanOrEqual(9 * 60);
        expect(from + 180).toBeLessThanOrEqual(17 * 60);
      }
      const chosen = clock(pressed()[0].textContent!);
      slide(/Slide to move to/);
      await send();
      const start = new Date(sent()[0].newStartTime);
      const [h, min] = new Intl.DateTimeFormat("en-AU", {
        timeZone: perth,
        hour: "numeric",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .format(start)
        .split(":")
        .map(Number);
      // the time sent is the chip's time on Perth's clock, not the device's or Brisbane's
      expect(h * 60 + min).toBe(chosen);
      expect(start.getUTCHours()).toBe(Math.floor(chosen / 60) - 8);
      expect(sent()[0].confirmedOutsideHours).toEqual([]);
    });

    it("reads a typed time on Perth's clock", async () => {
      const at = per(2, 9);
      vi.setSystemTime(at);
      m.rows = [];
      mount({
        at,
        timeZone: perth,
        row: {
          ...hana,
          startTime: db(per(4, 9)),
          endTime: db(per(4, 12)),
          timeZone: perth,
        },
      });
      typeTime("2027-02-10", "13:00");
      slide(/Slide to move to Wed 10 Feb, 1:00 pm/);
      await send();
      expect(sent()[0]).toMatchObject({
        newStartTime: iso(per(10, 13)),
        newEndTime: iso(per(10, 16)),
        confirmedOutsideHours: [],
      });
    });
  });
});

describe("Move, with a move request waiting", () => {
  const waiting = (o: Record<string, unknown> = {}) => ({
    ...hana,
    pendingMove: {
      id: 9,
      initiator: "client",
      startsAt: iso(bne(9, 13)),
      endsAt: iso(bne(9, 16)),
      expiresAt: iso(bne(3, 9)),
      ...o,
    },
  });
  const notice = () =>
    screen
      .getByText("A move request is waiting")
      .closest(".tf-sit-notice") as HTMLElement;

  it("reads the request from the calendar row and leaves out one that ran out", () => {
    expect(pendingMoveOf(waiting(), now)).toMatchObject({
      id: 9,
      initiator: "client",
      startsAt: bne(9, 13),
    });
    expect(
      pendingMoveOf(waiting({ expiresAt: iso(bne(2, 8)) }), now)
    ).toBeNull();
    expect(pendingMoveOf(hana, now)).toBeNull();
    expect(pendingMoveOf({ ...hana, pendingMove: null }, now)).toBeNull();
  });

  it("says the client asked for a time, and declines it after the hold", async () => {
    m.rows = [waiting()];
    mount();
    expect(notice()).toHaveTextContent(
      "Hana asked to move to Tue 9 Feb, 1:00 pm to 4:00 pm"
    );
    expect(notice()).toHaveTextContent(
      "Moving the sitting here closes the request."
    );
    fireEvent.click(
      within(notice()).getByRole("button", {
        name: "Decline Hana’s move request",
      })
    );
    expect(m.calls).toEqual([]);
    await send();
    expect(m.calls).toEqual([
      { path: "reschedules.resolve", input: { id: 9, action: "decline" } },
    ]);
    // the held time is free again: everything is read again and the notice goes
    expect(refresh).toHaveBeenCalled();
    expect(m.freeRefetch).toHaveBeenCalled();
    expect(screen.queryByText("A move request is waiting")).toBeNull();
  });

  it("withdraws the artist's own proposal", async () => {
    m.rows = [waiting({ initiator: "artist" })];
    mount();
    expect(notice()).toHaveTextContent(
      "You proposed Tue 9 Feb, 1:00 pm to 4:00 pm. Hana has until"
    );
    fireEvent.click(
      within(notice()).getByRole("button", {
        name: "Withdraw your move request",
      })
    );
    await send();
    expect(m.calls).toEqual([
      { path: "reschedules.resolve", input: { id: 9, action: "withdraw" } },
    ]);
  });

  it("shows the server's words when the request was answered meanwhile, and keeps the notice", async () => {
    m.rows = [waiting()];
    m.resolveAnswer = () => {
      throw new Error("This request has already been answered.");
    };
    mount();
    fireEvent.click(
      within(notice()).getByRole("button", {
        name: "Decline Hana’s move request",
      })
    );
    await send();
    expect(within(notice()).getByRole("alert")).toHaveTextContent(
      "This request has already been answered."
    );
  });

  it("reads the request from the sitting's own day when the move window does not reach it", () => {
    m.rows = [];
    const location = memoryLocation({ path: "/calendar" });
    render(
      <Router hook={location.hook} searchHook={location.searchHook}>
        <div className="tf-root">
          <MoveSheet
            open
            data={{ ...data(), dayRows: [waiting()] } as SittingData}
            onClose={onClose}
          />
        </div>
      </Router>
    );
    expect(screen.getByText("A move request is waiting")).toBeTruthy();
  });

  it("moving the sitting itself says the waiting request is closed", async () => {
    m.rows = [waiting()];
    mount();
    slide(/Slide to move to/);
    await send();
    expect(m.calls.map(c => c.path)).toEqual(["appointments.reschedule"]);
    expect(result()).toHaveTextContent(
      "The move request that was waiting is closed."
    );
  });

  it("says nothing about a request when none is waiting", () => {
    mount();
    expect(screen.queryByText("A move request is waiting")).toBeNull();
  });
});
