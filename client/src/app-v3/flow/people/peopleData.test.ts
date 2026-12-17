import { describe, expect, it } from "vitest";
import { readCalendar } from "../home/homeData";
import {
  orbLabel,
  orbLines,
  projectText,
  readPeople,
  searchPeople,
} from "./peopleData";

const DAY = 86400000;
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
      now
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
      now
    );
    const hana = people.byId.get("c1")!;
    expect(hana.next?.id).toBe(2);
    expect(hana.project).toMatchObject({
      done: 1,
      total: 4,
      unfinished: false,
    });
    expect(projectText(hana.project)).toBe("Half sleeve, 1 of 4 sittings done");
    expect(orbLabel(hana, "thisWeek", now)).toMatch(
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
      now
    );
    expect(people.groups.dueBack.map(p => p.id)).toEqual(["c2", "c1"]);
    expect(people.byId.get("c1")!.reason).toBe(
      "Half sleeve unfinished, 2 of 4 done"
    );
    expect(orbLines(people.byId.get("c2")!, "dueBack", now)).toEqual([
      "14 weeks ago",
    ]);
    expect(people.groups.other.map(p => p.id)).toEqual(["c3"]);
  });

  it("does not call a person with an unconfirmed date due back", () => {
    const people = readPeople(
      [{ id: "c2", name: "Kenji Mori", hasUpcoming: true }],
      read([
        sitting({
          id: 2,
          clientId: "c2",
          status: "completed",
          startTime: at(-100),
          endTime: at(-100, 14),
        }),
      ]),
      now
    );
    expect(people.groups.other[0]).toMatchObject({
      id: "c2",
      unconfirmed: true,
    });
    expect(orbLines(people.groups.other[0], "other", now)).toEqual([
      "Not confirmed yet",
    ]);
  });

  it("says nothing is unconfirmed before the calendar is read, and stays neutral without it", () => {
    const people = readPeople(
      [{ id: "c2", name: "Kenji Mori", hasUpcoming: true }],
      [],
      now,
      null,
      false
    );
    expect(people.groups.other[0]).toMatchObject({
      unconfirmed: false,
      comingUp: true,
      reason: null,
    });
    expect(orbLines(people.groups.other[0], "other", now)).toEqual([
      "Has a sitting coming up",
    ]);
  });

  it("puts someone just added first in their row", () => {
    const people = readPeople(
      [
        { id: "a", name: "Aaron Ash" },
        { id: "z", name: "Zoe Zed" },
      ],
      [],
      now,
      "z"
    );
    expect(people.groups.other.map(p => p.id)).toEqual(["z", "a"]);
  });
});

describe("searchPeople", () => {
  it("matches names only, whatever the case and spacing", () => {
    const people = readPeople(
      [
        { id: "c1", name: "Hana  Sato" },
        { id: "c2", name: "Theo Grant" },
      ],
      [],
      now
    );
    expect(searchPeople(people, " hana sato").map(f => f.person.id)).toEqual([
      "c1",
    ]);
    expect(searchPeople(people, "")).toEqual([]);
  });
});
