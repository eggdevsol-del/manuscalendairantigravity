import { describe, expect, it } from "vitest";
import {
  blankDraft,
  openingDays,
  openingLabel,
  publicInput,
  zoneWords,
} from "./request";

const NOW = new Date("2027-02-27T23:00:00Z");
// Tue 2 Mar 9:00 and 9:30 am, Tue 9 Mar 9:00 am, in Brisbane
const STARTS = [
  "2027-03-01T23:00:00.000Z",
  "2027-03-01T23:30:00.000Z",
  "2027-03-08T23:00:00.000Z",
];

describe("openings as days on the artist's clock", () => {
  it("groups starts by the artist's day, whatever the device's zone", () => {
    expect(openingDays(STARTS, "Australia/Brisbane", NOW)).toEqual([
      {
        key: "2027-03-02",
        label: "Tue 2 Mar",
        starts: [
          { value: STARTS[0], label: "9:00 am" },
          { value: STARTS[1], label: "9:30 am" },
        ],
      },
      {
        key: "2027-03-09",
        label: "Tue 9 Mar",
        starts: [{ value: STARTS[2], label: "9:00 am" }],
      },
    ]);
    // the same instants are a Monday evening in New York
    expect(
      openingDays(STARTS.slice(0, 1), "America/New_York", NOW)[0].label
    ).toBe("Mon 1 Mar");
    expect(openingDays(["not a time"], "Australia/Brisbane", NOW)).toEqual([]);
  });

  it("says a picked time and the zone in words", () => {
    expect(openingLabel(STARTS[1], "Australia/Brisbane", NOW)).toBe(
      "Tue 2 Mar, 9:30 am"
    );
    expect(
      openingLabel("2027-02-28T23:00:00.000Z", "Australia/Brisbane", NOW)
    ).toBe("Tomorrow 9:00 am");
    expect(zoneWords("Australia/Brisbane")).toBe("Brisbane time");
    expect(zoneWords("America/New_York")).toBe("New York time");
  });
});

describe("a picked time in the request", () => {
  const filled = () => ({
    ...blankDraft(),
    idea: "A fine-line fern",
    name: "Jo Bloggs",
    email: "jo@example.com",
    phone: "0412345678",
    day: "04",
    month: "07",
    year: "1995",
    terms: true,
  });
  const o = { slug: "mia-rossi", referenceUrls: [] };

  it("goes with its service", () => {
    const input = publicInput(
      { ...filled(), service: "Fine-line piece", start: STARTS[0] },
      o
    );
    expect(input).toMatchObject({
      requestedStart: STARTS[0],
      requestedService: "Fine-line piece",
    });
  });

  it("is left out with no time, or with no service to give it a length", () => {
    expect(
      publicInput({ ...filled(), service: "Fine-line piece" }, o)
    ).not.toHaveProperty("requestedStart");
    const noService = publicInput({ ...filled(), start: STARTS[0] }, o);
    expect(noService).not.toHaveProperty("requestedStart");
    expect(noService).not.toHaveProperty("requestedService");
    expect(blankDraft().start).toBe("");
  });
});
