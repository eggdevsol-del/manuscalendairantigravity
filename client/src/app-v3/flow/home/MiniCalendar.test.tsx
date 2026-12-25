import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import * as scheduling from "../scheduling";
import { MiniCalendar } from "./HomeGroups";
import { miniDays } from "./homeData";
import { fmtDate } from "./zoneTime";

const HOURS = JSON.stringify(
  Object.fromEntries(
    ["friday", "saturday", "sunday"].map(day => [
      day,
      { enabled: true, start: "09:00", end: "24:00", type: "work" },
    ])
  )
);
const deviceZone = process.env.TZ;
afterEach(() => {
  if (deviceZone === undefined) delete process.env.TZ;
  else process.env.TZ = deviceZone;
});

/* The columns are the artist's days, so a phone west (or east) of the artist names the same ones. */
describe("Home's three days on a phone in another zone", () => {
  it.each([
    ["Australia/Sydney", "America/New_York"],
    ["Pacific/Auckland", "Australia/Perth"],
    ["Pacific/Auckland", "Pacific/Honolulu"],
    ["Australia/Perth", "Pacific/Auckland"],
  ])("names %s days on a phone in %s", (zone, device) => {
    process.env.TZ = device;
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(device);
    // 7:00 am on Friday 15 January 2027 for the artist
    const now = scheduling.instantAt("2027-01-15", 420, zone);
    const { days, lo, hi } = miniDays([], [], HOURS, now, zone);
    render(<MiniCalendar days={days} lo={lo} hi={hi} now={now} />);
    const links = screen.getAllByRole("link");
    expect(
      links.map(a => a.getAttribute("aria-label")!.split(", ")[0])
    ).toEqual([
      "Friday 15 January",
      "Saturday 16 January",
      "Sunday 17 January",
    ]);
    expect(
      links.map(a => a.querySelector(".tf-home-mini-head")!.textContent)
    ).toEqual(["Today", "Sat 16", "Sun 17"]);
    expect(links.map(a => a.getAttribute("href"))).toEqual([
      "/calendar?date=2027-01-15T12:00",
      "/calendar?date=2027-01-16T12:00",
      "/calendar?date=2027-01-17T12:00",
    ]);
    // the footnote LockHome writes under them: "Today to Sun 17 Jan"
    expect(fmtDate(days[2].day, zone)).toMatch(/^Sun,? 17 Jan/);
    // a day that closes at midnight is open to its end
    expect(hi).toBe(1440);
  });
});
