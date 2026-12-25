import { describe, expect, it } from "vitest";
import { readCalendar } from "../home/homeData";
import {
  TAG_SUGGESTIONS,
  cleanTag,
  orbLabel,
  orbLines,
  projectText,
  readPeople,
  sameTag,
  searchPeople,
  tagChoices,
} from "./peopleData";

const DAY = 86400000;
// the samples below are written on this device's clock, so it stands in for the artist's saved zone
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const now = new Date(2026, 11, 17, 9, 0).getTime();
const at = (days: number, hour = 10) => {
  const d = new Date(now + days * DAY);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};
const sitting = (over: Record<string, unknown>) => ({
  id: 1,
  clientId: "c1",
  clientName: "Hana Sato",
  serviceName: "Half sleeve",
  status: "confirmed",
  sessionPlanId: 1,
  sessionIndex: 1,
  sessionTotal: 1,
  startTime: at(1),
  endTime: at(1, 14),
  ...over,
});
const read = (rows: Record<string, unknown>[]) => readCalendar(rows).sittings;

describe("readPeople", () => {
  it("puts people in rows by their next sitting and counts the next 8 weeks", () => {
    const people = readPeople(
      [
        { id: "c1", name: "Hana Sato" },
        { id: "c2", name: "Kenji Mori" },
        { id: "c3", name: "Lucy Fern" },
        { id: "c4", name: "Sam Ode" },
      ],
      read([
        sitting({
          id: 1,
          clientId: "c1",
          startTime: at(2),
          endTime: at(2, 14),
        }),
        sitting({
          id: 2,
          clientId: "c2",
          startTime: at(20),
          endTime: at(20, 14),
        }),
        sitting({
          id: 3,
          clientId: "c3",
          startTime: at(70),
          endTime: at(70, 14),
        }),
      ]),
      now,
      ZONE
    );
    expect(people.groups.thisWeek.map(p => p.id)).toEqual(["c1"]);
    expect(people.groups.thisMonth.map(p => p.id)).toEqual(["c2"]);
    expect(people.groups.later.map(p => p.id)).toEqual(["c3"]);
    expect(people.groups.other.map(p => p.id)).toEqual(["c4"]);
    expect(people.bookedCount).toBe(2);
  });

  it("counts a project's finished sittings for the ring", () => {
    const people = readPeople(
      [{ id: "c1", name: "Hana Sato" }],
      read([
        sitting({
          id: 1,
          status: "completed",
          sessionIndex: 1,
          sessionTotal: 4,
          startTime: at(-30),
          endTime: at(-30, 14),
        }),
        sitting({
          id: 2,
          sessionIndex: 2,
          sessionTotal: 4,
          startTime: at(3),
          endTime: at(3, 14),
        }),
      ]),
      now,
      ZONE
    );
    const hana = people.byId.get("c1")!;
    expect(hana.next?.id).toBe(2);
    expect(hana.project).toMatchObject({
      done: 1,
      total: 4,
      unfinished: false,
    });
    expect(projectText(hana.project)).toBe("Half sleeve, 1 of 4 sittings done");
    expect(orbLabel(hana, "thisWeek", now, ZONE)).toMatch(
      /^Hana Sato, Half sleeve, 1 of 4 sittings done, next sitting /
    );
  });

  it("suggests someone is due back for an unfinished project or a sitting about 12 weeks ago", () => {
    const people = readPeople(
      [
        { id: "c1", name: "Hana Sato" },
        { id: "c2", name: "Kenji Mori" },
        { id: "c3", name: "Ines Ruiz" },
      ],
      read([
        sitting({
          id: 1,
          clientId: "c1",
          status: "completed",
          sessionIndex: 2,
          sessionTotal: 4,
          startTime: at(-20),
          endTime: at(-20, 14),
        }),
        sitting({
          id: 2,
          clientId: "c2",
          status: "completed",
          startTime: at(-100),
          endTime: at(-100, 14),
        }),
        sitting({
          id: 3,
          clientId: "c3",
          status: "completed",
          startTime: at(-20),
          endTime: at(-20, 14),
        }),
      ]),
      now,
      ZONE
    );
    expect(people.groups.dueBack.map(p => p.id)).toEqual(["c2", "c1"]);
    expect(people.byId.get("c1")!.reason).toBe(
      "Half sleeve unfinished, 2 of 4 done"
    );
    expect(orbLines(people.byId.get("c2")!, "dueBack", now, ZONE)).toEqual([
      "14 weeks ago",
    ]);
    expect(people.groups.other.map(p => p.id)).toEqual(["c3"]);
  });

  it("does not call a person with an unconfirmed date due back", () => {
    const people = readPeople(
      [{ id: "c2", name: "Kenji Mori", hasPendingBooking: true }],
      read([
        sitting({
          id: 2,
          clientId: "c2",
          status: "completed",
          startTime: at(-100),
          endTime: at(-100, 14),
        }),
      ]),
      now,
      ZONE
    );
    expect(people.groups.other[0]).toMatchObject({
      id: "c2",
      unconfirmed: true,
    });
    expect(orbLines(people.groups.other[0], "other", now, ZONE)).toEqual([
      "Not confirmed yet",
    ]);
  });

  it("says nothing is unconfirmed before the calendar is read, and stays neutral without it", () => {
    const people = readPeople(
      [{ id: "c2", name: "Kenji Mori", hasUpcoming: true }],
      [],
      now,
      ZONE,
      null,
      false
    );
    expect(people.groups.other[0]).toMatchObject({
      unconfirmed: false,
      comingUp: true,
      reason: null,
    });
    expect(orbLines(people.groups.other[0], "other", now, ZONE)).toEqual([
      "Has a sitting coming up",
    ]);
  });

  it("never reads a confirmed sitting the calendar does not show as unconfirmed", () => {
    const people = readPeople(
      [{ id: "c2", name: "Kenji Mori", hasUpcoming: true }],
      [],
      now,
      ZONE
    );
    expect(people.groups.other).toEqual([]);
    expect(people.groups.later[0]).toMatchObject({
      unconfirmed: false,
      comingUp: false,
      bookedBeyond: true,
    });
    // before the calendar is read, a date waiting on its deposit still says one is coming up
    const waiting = readPeople(
      [{ id: "c2", name: "Kenji Mori", hasPendingBooking: true }],
      [],
      now,
      ZONE,
      null,
      false
    );
    expect(waiting.groups.other[0].comingUp).toBe(true);
  });

  it("lists people not booked yet newest first", () => {
    const people = readPeople(
      [
        { id: "old", name: "Aaron Ash", addedAt: "2026-01-04T00:00:00.000Z" },
        { id: "unknown", name: "Bea Bell" },
        { id: "new", name: "Zoe Zed", addedAt: "2026-12-15T00:00:00.000Z" },
        { id: "mid", name: "Cal Cole", addedAt: "2026-06-01T00:00:00.000Z" },
      ],
      [],
      now,
      ZONE
    );
    expect(people.groups.other.map(p => p.id)).toEqual([
      "new",
      "mid",
      "old",
      "unknown",
    ]);
    expect(people.byId.get("new")!.addedAt).toBe(
      Date.parse("2026-12-15T00:00:00.000Z")
    );
  });

  it("rings the project from the client list, which counts sittings the calendar cannot see", () => {
    const people = readPeople(
      [
        {
          id: "c1",
          name: "Hana Sato",
          project: { sessionPlanId: 1, name: "Half sleeve", done: 3, total: 5 },
        },
        // no sittings in the calendar's range at all: the list still knows the project
        {
          id: "c2",
          name: "Kenji Mori",
          project: { sessionPlanId: 7, name: "Koi", done: 1, total: 3 },
        },
      ],
      read([
        sitting({
          id: 1,
          clientId: "c1",
          status: "confirmed",
          sessionIndex: 4,
          sessionTotal: 5,
          startTime: at(4),
          endTime: at(4, 14),
        }),
      ]),
      now,
      ZONE
    );
    expect(people.byId.get("c1")!.project).toEqual({
      name: "Half sleeve",
      done: 3,
      total: 5,
      progress: 0.6,
      unfinished: false,
    });
    const kenji = people.byId.get("c2")!;
    expect(kenji.project).toMatchObject({
      done: 1,
      total: 3,
      unfinished: true,
    });
    expect(people.groups.dueBack.map(p => p.id)).toEqual(["c2"]);
    expect(kenji.reason).toBe("Koi unfinished, 1 of 3 done");
    expect(orbLines(kenji, "dueBack", now, ZONE)).toEqual(["1 of 3 done"]);
  });

  it("keeps someone booked past the calendar's range out of Due back", () => {
    // sitting 2 of 3 is confirmed 14 months out, past the year the calendar reads
    const people = readPeople(
      [
        {
          id: "c2",
          name: "Kenji Mori",
          hasUpcoming: true,
          project: { sessionPlanId: 7, name: "Koi", done: 1, total: 3 },
        },
      ],
      [],
      now,
      ZONE
    );
    const kenji = people.byId.get("c2")!;
    expect(people.groups.dueBack).toEqual([]);
    // booked, so never under "Not booked yet": Later, after anyone with a date the calendar shows
    expect(people.groups.later.map(p => p.id)).toEqual(["c2"]);
    expect(people.groupOf.get("c2")).toBe("later");
    expect(kenji).toMatchObject({
      bookedBeyond: true,
      unconfirmed: false,
      comingUp: false,
      reason: null,
    });
    expect(kenji.project).toMatchObject({
      done: 1,
      total: 3,
      unfinished: false,
    });
    expect(orbLines(kenji, "later", now, ZONE)).toEqual(["Has a sitting coming up"]);
    // a sitting in the calendar is the next one, not one beyond it
    const shown = readPeople(
      [{ id: "c1", name: "Hana Sato", hasUpcoming: true }],
      read([sitting({ id: 1, clientId: "c1" })]),
      now,
      ZONE
    );
    expect(shown.byId.get("c1")!.bookedBeyond).toBe(false);
  });

  it("says a quote is out or they are on the waitlist, and a quote out is not due back", () => {
    const people = readPeople(
      [
        {
          id: "q",
          name: "Quinn Quote",
          quoteSent: true,
          hasLead: true,
          project: { sessionPlanId: 2, name: "Rose", done: 1, total: 2 },
        },
        { id: "w", name: "Wren Wait", onWaitlist: true, hasLead: true },
        { id: "l", name: "Lee Lead", hasLead: true },
      ],
      [],
      now,
      ZONE
    );
    expect(people.groups.dueBack).toEqual([]);
    const lines = (id: string) =>
      orbLines(people.byId.get(id)!, people.groupOf.get(id)!, now, ZONE);
    expect(lines("q")).toEqual(["Quote sent"]);
    expect(lines("w")).toEqual(["On the waitlist"]);
    expect(lines("l")).toEqual(["Sent a request"]);
    expect(orbLabel(people.byId.get("q")!, "other", now, ZONE)).toBe(
      "Quinn Quote, Quote sent"
    );
  });

  it("puts someone just added first in their row", () => {
    const people = readPeople(
      [
        { id: "a", name: "Aaron Ash" },
        { id: "z", name: "Zoe Zed" },
      ],
      [],
      now,
      ZONE,
      "z"
    );
    expect(people.groups.other.map(p => p.id)).toEqual(["z", "a"]);
  });
});

describe("searchPeople", () => {
  it("matches names, whatever the case and spacing", () => {
    const people = readPeople(
      [
        { id: "c1", name: "Hana  Sato" },
        { id: "c2", name: "Theo Grant" },
      ],
      [],
      now,
      ZONE
    );
    expect(searchPeople(people, " hana sato").map(f => f.person.id)).toEqual([
      "c1",
    ]);
    expect(searchPeople(people, "")).toEqual([]);
  });
});

describe("tags", () => {
  it("are on each person, and an empty list when the server sends none", () => {
    const people = readPeople(
      [
        { id: "c1", name: "Hana Sato", tags: ["Latex allergy", " "] },
        { id: "c2", name: "Theo Grant" },
        { id: "c3", name: "Ivy Moss", tags: null },
      ],
      [],
      now,
      ZONE
    );
    expect(people.byId.get("c1")?.tags).toEqual(["Latex allergy"]);
    expect(people.byId.get("c2")?.tags).toEqual([]);
    expect(people.byId.get("c3")?.tags).toEqual([]);
  });

  it("are searched as well as names", () => {
    const people = readPeople(
      [
        { id: "c1", name: "Hana Sato", tags: ["Latex allergy"] },
        { id: "c2", name: "Theo Grant", tags: ["Prefers quiet"] },
        { id: "c3", name: "Latoya Ng" },
      ],
      [],
      now,
      ZONE
    );
    expect(searchPeople(people, "LATEX").map(f => f.person.id)).toEqual([
      "c1",
    ]);
    expect(
      searchPeople(people, "la")
        .map(f => f.person.id)
        .sort()
    ).toEqual(["c1", "c3"]);
    expect(searchPeople(people, "quiet").map(f => f.person.id)).toEqual([
      "c2",
    ]);
  });

  it("offer the suggestions first, then the artist's own, each once", () => {
    expect(tagChoices([])).toEqual(
      TAG_SUGGESTIONS.map(tag => ({ tag, on: false, own: false }))
    );
    const choices = tagChoices(["faints", "Left-handed", "LEFT-HANDED"]);
    expect(choices.find(c => c.tag === "Faints")).toEqual({
      tag: "Faints",
      on: true,
      own: false,
    });
    expect(choices.slice(TAG_SUGGESTIONS.length)).toEqual([
      { tag: "Left-handed", on: true, own: true },
    ]);
  });

  it("are compared and stored the way people type them", () => {
    expect(cleanTag("  Left   handed ")).toBe("Left handed");
    expect(sameTag("latex  ALLERGY", "Latex allergy")).toBe(true);
    expect(sameTag("Latex", "Latex allergy")).toBe(false);
  });
});
