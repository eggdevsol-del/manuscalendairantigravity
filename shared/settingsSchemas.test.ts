// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PRACTICE_SETTINGS } from "./practiceFixtures";
import {
  SCHEDULE_MAX_BYTES,
  clockMinutes,
  newSettingsIssues,
  settingsRefusalMessage,
  serviceBookNow,
  servicesIssues,
  workScheduleIssues,
  type SettingsIssue,
} from "./settingsSchemas";

const names = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];
/** The shape the Working hours page saves (as in businessHours.test.ts). */
const week = (patch: Record<string, object> = {}) =>
  JSON.stringify(
    Object.fromEntries(
      names.map((day, i) => [
        day,
        {
          day,
          enabled: i < 5,
          start: "09:00",
          end: "17:30",
          startTime: "09:00",
          endTime: "17:30",
          type: "work",
          breaks: [],
          ...patch[day],
        },
      ])
    )
  );
const codes = (raw: unknown) => workScheduleIssues(raw).map(i => i.code);

describe("workScheduleIssues: every saved shape passes", () => {
  it("passes the shapes businessHours.test.ts reads", () => {
    const shapes: unknown[] = [
      week(),
      week({ monday: { breaks: [{ startTime: "12:00", endTime: "13:00" }] } }),
      week({ wednesday: { type: "design" } }),
      week({ tuesday: { start: "", end: "", startTime: "", endTime: "" } }),
      JSON.stringify({
        monday: { enabled: true, start: "09:00", end: "17:00" },
      }),
      JSON.stringify(
        Object.fromEntries(
          names.map(day => [
            day,
            { enabled: true, start: "20:00", end: "04:00" },
          ])
        )
      ),
      JSON.stringify(
        names.map(day => ({
          day: day[0].toUpperCase() + day.slice(1),
          enabled: true,
          start: "09:00",
          end: "17:00",
        }))
      ),
      JSON.stringify({
        sunday: { enabled: true, start: "01:00", end: "09:00" },
      }),
      [{ day: "Wednesday", enabled: true, start: "09:00", end: "17:00" }],
      [
        {
          day: "Wednesday",
          enabled: true,
          startTime: "09:00",
          endTime: "17:00",
        },
      ],
      { wednesday: { enabled: true, startTime: "09:00", endTime: "17:00" } },
      {
        wed: { day: "Wednesday", enabled: true, start: "09:00", end: "17:00" },
      },
      { Wed: { enabled: true, start: "09:00 AM", end: "05:00 PM" } },
      JSON.stringify({
        monday: { enabled: false, start: "09:00", end: "17:00" },
      }),
      ...[
        [1, "work"],
        ["true", ""],
        [true, null],
        ["false", "work"],
      ].map(([enabled, type]) =>
        JSON.stringify(
          Object.fromEntries(
            names
              .slice(0, 5)
              .map(day => [
                day,
                { enabled, start: "09:00", end: "17:00", type },
              ])
          )
        )
      ),
      JSON.stringify(
        Object.fromEntries(
          names
            .slice(0, 5)
            .map(day => [
              day,
              { enabled: true, start: "09:00", end: "17:00", type: "personal" },
            ])
        )
      ),
      // nothing set up, or entries that are not days at all: left alone, as the calendar does
      undefined,
      null,
      "",
      "{}",
      "[]",
      '{"mon":true,"tue":true}',
      JSON.stringify([null, "monday", { enabled: true }]),
      JSON.stringify({ timezone: "Australia/Brisbane", ...JSON.parse(week()) }),
      PRACTICE_SETTINGS.workSchedule,
    ];
    for (const shape of shapes)
      expect(workScheduleIssues(shape), JSON.stringify(shape)).toEqual([]);
  });

  it("passes the end of the day the Hours card saves as 24:00", () => {
    expect(clockMinutes("24:00")).toBe(1440);
    expect(
      codes(
        week({
          monday: {
            start: "00:00",
            end: "24:00",
            startTime: "00:00",
            endTime: "24:00",
          },
        })
      )
    ).toEqual([]);
  });

  it("passes overnight hours with a break after midnight", () => {
    expect(
      codes(
        JSON.stringify({
          friday: {
            enabled: true,
            start: "18:00",
            end: "02:00",
            breaks: [
              { start: "21:00", end: "21:30" },
              { start: "00:30", end: "01:00" },
            ],
          },
        })
      )
    ).toEqual([]);
  });
});

describe("workScheduleIssues: clearly broken input is refused", () => {
  it("refuses unreadable times on an open day, not on a closed one", () => {
    const soon = JSON.stringify({
      monday: { enabled: true, start: "soon", end: "later" },
    });
    expect(codes(soon)).toEqual(["time"]);
    expect(workScheduleIssues(soon)[0]).toMatchObject({
      day: "monday",
      message: "Monday’s hours can’t be read. Choose a start and an end time.",
    });
    expect(
      codes(
        JSON.stringify({
          monday: { enabled: false, start: "soon", end: "later" },
        })
      )
    ).toEqual([]);
    expect(codes(week({ tuesday: { start: "25:00" } }))).toEqual(["time"]);
  });

  it("refuses a day that opens and closes at the same time", () => {
    expect(codes(week({ monday: { start: "09:00", end: "09:00" } }))).toEqual([
      "empty-day",
    ]);
  });

  it("refuses a break outside the day, backwards, or overlapping another", () => {
    expect(
      codes(week({ monday: { breaks: [{ start: "08:00", end: "09:30" }] } }))
    ).toEqual(["break-outside"]);
    expect(
      codes(week({ monday: { breaks: [{ start: "17:00", end: "18:00" }] } }))
    ).toEqual(["break-outside"]);
    expect(
      codes(week({ monday: { breaks: [{ start: "13:00", end: "12:00" }] } }))
    ).toEqual(["break-time"]);
    expect(
      codes(
        week({
          monday: {
            breaks: [
              { start: "12:00", end: "13:00" },
              { startTime: "12:30", endTime: "13:30" },
            ],
          },
        })
      )
    ).toEqual(["break-overlap"]);
    // overnight: a break after the morning close is outside
    expect(
      codes(
        JSON.stringify({
          friday: {
            enabled: true,
            start: "18:00",
            end: "02:00",
            breaks: [{ start: "02:30", end: "03:00" }],
          },
        })
      )
    ).toEqual(["break-outside"]);
  });

  it("refuses two entries for one weekday", () => {
    expect(
      codes(
        JSON.stringify([
          { day: "Monday", enabled: true, start: "09:00", end: "17:00" },
          { day: "mon", enabled: true, start: "10:00", end: "18:00" },
        ])
      )
    ).toEqual(["duplicate-day"]);
    expect(
      codes(
        JSON.stringify({
          monday: { enabled: true, start: "09:00", end: "17:00" },
          mon: { enabled: false },
        })
      )
    ).toEqual(["duplicate-day"]);
  });

  it("refuses text that is not a week, and a week over 20 kB", () => {
    expect(codes("not json")).toEqual(["format"]);
    expect(codes("42")).toEqual(["format"]);
    const huge = JSON.stringify({
      monday: { enabled: true, note: "x".repeat(SCHEDULE_MAX_BYTES) },
    });
    expect(codes(huge)).toEqual(["size"]);
  });
});

describe("servicesIssues", () => {
  it("passes every saved shape, including numbers saved as text", () => {
    for (const list of [
      undefined,
      null,
      "",
      "[]",
      PRACTICE_SETTINGS.services,
      JSON.stringify([
        { name: "Flash", duration: "60", price: "150", sittings: "1" },
        { name: "Sleeve", duration: 480, price: 1000.5, sittings: 6 },
        { id: "1", name: "Intro", durationMinutes: 60, price: null },
        { name: "Custom", price: "", description: "", showInFunnel: false },
        {
          name: "Walk-in",
          duration: 30,
          price: 0,
          bookNow: true,
          colour: "red",
        },
      ]),
    ])
      expect(servicesIssues(list), String(list)).toEqual([]);
  });

  it("refuses broken fields", () => {
    const one = (service: object) =>
      servicesIssues(JSON.stringify([service])).map(i => i.code);
    expect(one({ name: "Flash", price: -1 })).toEqual(["price"]);
    expect(one({ name: "Flash", price: "abc" })).toEqual(["price"]);
    expect(one({ name: "  " })).toEqual(["name"]);
    expect(one({ name: "x".repeat(121) })).toEqual(["name"]);
    expect(one({ name: "Flash", duration: 0 })).toEqual(["duration"]);
    expect(one({ name: "Flash", duration: 90.5 })).toEqual(["duration"]);
    expect(one({ name: "Flash", duration: 1441 })).toEqual(["duration"]);
    expect(one({ name: "Flash", sittings: 0 })).toEqual(["sittings"]);
    expect(one({ name: "Flash", sittings: 53 })).toEqual(["sittings"]);
    expect(one({ name: "Flash", bookNow: "yes" })).toEqual(["flag"]);
    expect(one({ name: "Flash", showInFunnel: 1 })).toEqual(["flag"]);
    expect(one({ name: "Flash", description: "x".repeat(2001) })).toEqual([
      "description",
    ]);
    expect(servicesIssues('{"name":"Flash"}').map(i => i.code)).toEqual([
      "format",
    ]);
    expect(
      servicesIssues(
        JSON.stringify(
          Array.from({ length: 101 }, (_, i) => ({ name: `S${i}` }))
        )
      ).map(i => i.code)
    ).toEqual(["count"]);
  });

  it("reads book-now as off unless it is true", () => {
    expect(serviceBookNow({ name: "Flash" })).toBe(false);
    expect(serviceBookNow({ name: "Flash", bookNow: "true" })).toBe(false);
    expect(serviceBookNow({ name: "Flash", bookNow: true })).toBe(true);
  });
});

describe("newSettingsIssues: only what a change brings in", () => {
  it("lets a week with an old problem change elsewhere, even saved in another shape", () => {
    const stored = JSON.stringify({
      monday: {
        enabled: true,
        start: "09:00",
        end: "17:00",
        breaks: [{ start: "08:00", end: "08:30" }],
      },
      tuesday: { enabled: true, start: "09:00", end: "17:00" },
    });
    const next = JSON.stringify({
      monday: {
        day: "monday",
        enabled: true,
        start: "09:00",
        end: "17:00",
        startTime: "09:00",
        endTime: "17:00",
        breaks: [{ start: "08:00", end: "08:30" }],
      },
      tuesday: { enabled: true, start: "10:00", end: "17:00" },
    });
    expect(workScheduleIssues(next)).toHaveLength(1);
    expect(
      newSettingsIssues(workScheduleIssues(next), workScheduleIssues(stored))
    ).toEqual([]);
    const broken = JSON.stringify({
      ...JSON.parse(next),
      tuesday: { enabled: true, start: "10:00", end: "10:00" },
    });
    expect(
      newSettingsIssues(workScheduleIssues(broken), workScheduleIssues(stored))
    ).toMatchObject([{ code: "empty-day", day: "tuesday" }]);
  });

  it("lets a list with an old broken service change another, but not add a broken one", () => {
    const stored = JSON.stringify([
      { name: "Custom", duration: 0, price: 0 },
      { name: "Flash", duration: 60, price: 150 },
    ]);
    const edited = JSON.stringify([
      { name: "Custom", duration: 0, price: 0, sittings: 1 },
      { name: "Flash", duration: 90, price: 150 },
    ]);
    expect(
      newSettingsIssues(servicesIssues(edited), servicesIssues(stored))
    ).toEqual([]);
    const added = JSON.stringify([
      ...JSON.parse(edited),
      { name: "Touch up", duration: 0, price: 0 },
    ]);
    expect(
      newSettingsIssues(servicesIssues(added), servicesIssues(stored))
    ).toMatchObject([{ code: "duration", index: 2 }]);
  });
});

describe("settingsRefusalMessage: the words of a refused save", () => {
  const issue = (message: string) =>
    ({ code: "time", key: message, message }) as SettingsIssue;

  it("names every problem up to three, then counts the rest", () => {
    expect(settingsRefusalMessage([issue("A.")])).toBe("A.");
    expect(settingsRefusalMessage([issue("A."), issue("B.")])).toBe("A. B.");
    expect(settingsRefusalMessage(["A.", "B.", "C.", "D."].map(issue))).toBe(
      "A. B. C. There is 1 more to fix."
    );
    expect(
      settingsRefusalMessage(["A.", "B.", "C.", "D.", "E."].map(issue))
    ).toBe("A. B. C. There are 2 more to fix.");
  });
});
