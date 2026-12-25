import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkBusinessHours } from "@shared/businessHours";
const m = vi.hoisted(() => ({
  save: vi.fn(),
  reschedule: vi.fn(),
  settings: undefined as any,
  settingsError: null as any,
}));
vi.mock("@/lib/trpc", () => {
  const mutation = { useMutation: () => ({ mutateAsync: m.save }) };
  return {
    trpc: {
      useUtils: () =>
        new Proxy({}, { get: () => ({ invalidate: async () => {} }) }),
      artistSettings: {
        get: {
          useQuery: () => ({ data: m.settings, error: m.settingsError }),
        },
        getPublicByArtistId: { useQuery: () => ({ data: undefined }) },
        upsert: mutation,
      },
      clientProfile: { updateClientProfile: mutation },
      appointments: {
        update: mutation,
        reschedule: { useMutation: () => ({ mutateAsync: m.reschedule }) },
        batchUpdateClientPrices: mutation,
      },
    },
  };
});
vi.mock("@/components/ui/overlays/sheet-shell", () => ({
  SheetShell: ({ children }: any) => <div>{children}</div>,
}));
import { EditBookingModal } from "./EditBookingModal";

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
// A two-hour sitting, moved to 8:00 pm on a Thursday; hours are 9:00 am to 5:00 pm on weekdays.
const appointment = {
  id: 7,
  artistId: "artist",
  clientId: "client",
  timeZone: zone,
  startTime: new Date("2027-02-03T10:00").toISOString(),
  endTime: new Date("2027-02-03T12:00").toISOString(),
};
const workSchedule = JSON.stringify(
  Object.fromEntries(
    ["monday", "tuesday", "wednesday", "thursday", "friday"].map(day => [
      day,
      { enabled: true, start: "09:00", end: "17:00", type: "work" },
    ])
  )
);
const start = new Date("2027-02-04T20:00"),
  end = new Date("2027-02-04T22:00");
const key = `${start.toISOString()}/${end.toISOString()}`;
const open = (over: object = {}) => {
  const done = vi.fn();
  render(
    <EditBookingModal
      isOpen
      onClose={() => {}}
      appointment={{ ...appointment, ...over }}
      onSuccess={done}
    />
  );
  fireEvent.click(screen.getByText("Reschedule"));
  fireEvent.change(screen.getByLabelText("Date"), {
    target: { value: "2027-02-04" },
  });
  fireEvent.change(screen.getByLabelText("Time"), {
    target: { value: "20:00" },
  });
  return done;
};
const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Confirm reschedule" }));
const refusal = (issueKey: string) =>
  Object.assign(new Error("This sitting is outside your business hours."), {
    data: {
      outsideHours: [
        {
          ...checkBusinessHours(workSchedule, zone, start, end)!,
          key: issueKey,
        },
      ],
    },
  });
beforeEach(() => {
  m.save.mockReset().mockResolvedValue({});
  m.reschedule.mockReset().mockResolvedValue({ requiresApproval: false });
  // what the server sends an artist who has set no hours
  m.settings = {
    userId: "artist",
    workSchedule: JSON.stringify({}),
    timeZone: zone,
  };
  m.settingsError = null;
});

it("asks before saving when the artist's hours are known, and clears the reminder once confirmed", async () => {
  m.settings = { userId: "artist", workSchedule, timeZone: zone };
  const done = open();
  const group = screen.getByRole("group", {
    name: "Outside your business hours",
  });
  expect(group).toHaveTextContent("Ends 5 h after you close at 5:00 pm");
  expect(
    screen.getByRole("button", { name: "Change the time" })
  ).toBeInTheDocument();
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Confirm this sitting"
  );
  expect(m.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /^Book anyway/ }));
  expect(screen.queryByRole("alert")).toBeNull();
  save();
  await waitFor(() =>
    expect(m.save).toHaveBeenCalledWith({
      id: 7,
      startTime: start.toISOString(),
      endTime: end.toISOString(),
      confirmedOutsideHours: [key],
    })
  );
  await waitFor(() => expect(done).toHaveBeenCalled());
});
it("asks about a server refusal for the time on screen, then saves with that confirmation", async () => {
  m.save.mockRejectedValueOnce(refusal(key));
  const done = open();
  expect(screen.queryByRole("group", { name: /business hours/ })).toBeNull();
  save();
  const group = await screen.findByRole("group", {
    name: "Outside your business hours",
  });
  expect(group).toHaveTextContent("Ends 5 h after you close at 5:00 pm");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Book anyway/ }));
  save();
  await waitFor(() =>
    expect(m.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ confirmedOutsideHours: [key] })
    )
  );
  await waitFor(() => expect(done).toHaveBeenCalled());
});
it("shows the server's message when the refusal is about a time that is not on screen", async () => {
  m.save.mockRejectedValueOnce(refusal("2027-02-03T14:00:00.000Z/other"));
  open();
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This sitting is outside your business hours."
  );
  expect(screen.queryByRole("group", { name: /business hours/ })).toBeNull();
});
it("moves a confirmed sitting with the reschedule that tells the client", async () => {
  const done = open({ status: "confirmed" });
  save();
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(m.reschedule).toHaveBeenCalledTimes(1);
  expect(m.reschedule).toHaveBeenCalledWith(
    expect.objectContaining({
      appointmentId: 7,
      newStartTime: start.toISOString(),
      newEndTime: end.toISOString(),
      requestApproval: false,
      allowOutsideOfferDates: false,
    })
  );
  expect(m.save).not.toHaveBeenCalled();
});
it("asks how to go on when the move leaves the promotion's dates", async () => {
  m.reschedule.mockResolvedValueOnce({
    requiresApproval: true,
    terms: { oldEstimateCents: 80000, estimateCents: 100000 },
  });
  const done = open({ status: "confirmed" });
  save();
  expect(
    await screen.findByRole("group", { name: "Promotion dates" })
  ).toHaveTextContent("Not moved yet");
  expect(done).not.toHaveBeenCalled();
  m.reschedule.mockResolvedValueOnce({ requiresApproval: true });
  fireEvent.click(
    screen.getByRole("button", { name: "Ask them to approve the new price" })
  );
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(m.reschedule).toHaveBeenLastCalledWith(
    expect.objectContaining({ requestApproval: true })
  );
});

// 10:00 am to 12:00 pm in Brisbane, whatever clock the device is on.
const brisbane = {
  timeZone: "Australia/Brisbane",
  status: "confirmed",
  startTime: "2027-02-03 00:00:00",
  endTime: "2027-02-03 02:00:00",
};
const show = (over: object = {}) => {
  const element = () => (
    <EditBookingModal
      isOpen
      onClose={() => {}}
      appointment={{ ...appointment, ...brisbane, ...over }}
      onSuccess={() => {}}
    />
  );
  const view = render(element());
  fireEvent.click(screen.getByText("Reschedule"));
  return { ...view, again: () => view.rerender(element()) };
};
describe("the clock times are typed on", () => {
  const deviceZone = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = "Australia/Perth";
    m.settings.timeZone = "Australia/Brisbane";
  });
  afterEach(() => {
    if (deviceZone === undefined) delete process.env.TZ;
    else process.env.TZ = deviceZone;
  });

  it("is the artist's saved one on a device in Perth", async () => {
    expect(new Date(2027, 1, 3).getTimezoneOffset()).toBe(-480);
    show();
    expect(screen.getByLabelText("Date")).toHaveValue("2027-02-03");
    expect(screen.getByLabelText("Time")).toHaveValue("10:00");
    expect(screen.getByLabelText("Time")).toHaveAccessibleDescription(
      "Brisbane time"
    );
    fireEvent.change(screen.getByLabelText("Time"), {
      target: { value: "11:00" },
    });
    save();
    await waitFor(() =>
      expect(m.reschedule).toHaveBeenCalledWith(
        expect.objectContaining({
          newStartTime: "2027-02-03T01:00:00.000Z",
          newEndTime: "2027-02-03T03:00:00.000Z",
        })
      )
    );
  });
  it("is the saved zone, not the one an older sitting was booked in", async () => {
    m.settings.timeZone = "Australia/Sydney";
    show();
    expect(screen.getByLabelText("Time")).toHaveValue("11:00");
    fireEvent.change(screen.getByLabelText("Time"), {
      target: { value: "12:00" },
    });
    expect(screen.getByText("Sydney time")).toBeInTheDocument();
    save();
    await waitFor(() =>
      expect(m.reschedule).toHaveBeenCalledWith(
        expect.objectContaining({ newStartTime: "2027-02-03T01:00:00.000Z" })
      )
    );
  });
  it("judges the artist's hours on that clock", () => {
    m.settings.workSchedule = workSchedule;
    show();
    // 8:00 am in Brisbane is an hour before opening; read in Perth it would be 10:00 am
    fireEvent.change(screen.getByLabelText("Time"), {
      target: { value: "08:00" },
    });
    expect(
      screen.getByRole("group", { name: "Outside your business hours" })
    ).toHaveTextContent("Starts 1 h before you open at 9:00 am");
  });
  it("takes no time and saves nothing until the zone is known", () => {
    const loaded = m.settings;
    m.settings = undefined;
    const view = show();
    expect(screen.getByLabelText("Time")).toBeDisabled();
    const button = screen.getByRole("button", { name: "Confirm reschedule" });
    expect(button).toBeDisabled();
    fireEvent.submit(button.closest("form")!);
    expect(m.reschedule).not.toHaveBeenCalled();
    m.settings = loaded;
    view.again();
    expect(screen.getByLabelText("Time")).toHaveValue("10:00");
    expect(button).toBeEnabled();
  });
  it("uses the sitting's own zone, named, when the settings cannot be read", () => {
    m.settings = undefined;
    m.settingsError = new Error("offline");
    show({ timeZone: "Pacific/Auckland" });
    expect(screen.getByLabelText("Time")).toHaveValue("13:00");
    expect(screen.getByText("Auckland time")).toBeInTheDocument();
  });
  it("refuses a date it cannot read instead of failing", async () => {
    show();
    const date = screen.getByLabelText("Date") as HTMLInputElement;
    date.type = "text"; // some desktop browsers let the year run past four digits
    fireEvent.change(date, { target: { value: "12027-02-04" } });
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Choose a valid date and time."
    );
    expect(m.reschedule).not.toHaveBeenCalled();
  });
});
