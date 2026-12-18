import { describe, expect, it } from "vitest";
import { practiceArtistBoard, practiceFreeSlots } from "./practiceFreeTime";
import { PRACTICE_SETTINGS } from "./practiceFixtures";

describe("practice free time", () => {
  const settings = {
    timeZone: "Australia/Brisbane",
    workSchedule: JSON.stringify({
      tuesday: { enabled: true, start: "09:00", end: "17:00" },
    }),
  };
  // Tuesday 2 March 2100 in Brisbane
  const from = new Date("2100-03-01T14:00:00Z");
  const to = new Date("2100-03-02T14:00:00Z");

  it("answers like the live freeSlots, leaving out sittings and the one being moved", () => {
    const sittings = [
      {
        id: 1,
        startTime: "2100-03-02T09:00:00+10:00",
        endTime: "2100-03-02T13:00:00+10:00",
        clientName: "Alex Taylor",
      },
    ];
    const taken = practiceFreeSlots(settings, sittings, {
      from,
      to,
      minutes: 240,
      step: 60,
    });
    expect(taken.slots.map(s => s.start)).toEqual(["2100-03-02T03:00:00.000Z"]);
    expect(taken.busy[0]).toMatchObject({
      kind: "sitting",
      clientName: "Alex Taylor",
    });
    const moving = practiceFreeSlots(settings, sittings, {
      from,
      to,
      minutes: 240,
      step: 60,
      excludeAppointmentId: 1,
    });
    expect(moving.slots).toHaveLength(5);
    expect(moving.busy).toEqual([]);
  });

  it("refuses windows over 56 days, and reads the practice hours", () => {
    expect(() =>
      practiceFreeSlots(settings, [], {
        from,
        to: new Date(+from + 57 * 86400000),
        minutes: 60,
      })
    ).toThrow("56 days");
    expect(
      practiceFreeSlots(PRACTICE_SETTINGS, [], {
        from: new Date(Date.now() + 86400000),
        to: new Date(Date.now() + 15 * 86400000),
        minutes: 60,
      }).slots.length
    ).toBeGreaterThan(0);
    expect(practiceArtistBoard()).toEqual({ items: [] });
  });
});
