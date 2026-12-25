// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import superjson from "superjson";
vi.mock("./usageActions", () => ({ usageActions: {} }));
vi.mock("./systemLogService", () => ({
  sysLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  createLog: vi.fn(),
}));
import { publicProcedure, router } from "../_core/trpc";
import { outsideHoursFromError } from "../../shared/businessHours";
import {
  confirmedOutsideHoursInput,
  OUTSIDE_ARTIST_HOURS,
  requireHoursConfirmed,
  requireWithinArtistHours,
} from "./businessHoursGuard";

const settings = {
  timeZone: "Australia/Brisbane",
  workSchedule: JSON.stringify({
    monday: { enabled: true, start: "09:00", end: "17:00" },
  }),
};
// Monday 2027-02-01, 4:00–6:00 pm in Brisbane.
const sitting = {
  start: "2027-02-01T06:00:00.000Z",
  end: "2027-02-01T08:00:00.000Z",
};
const key = `${sitting.start}/${sitting.end}`;

it("lets confirmed and in-hours sittings through and refuses the rest", () => {
  expect(() => requireHoursConfirmed(settings, [sitting])).toThrow(
    "Ends 1 h after you close at 5:00 pm"
  );
  expect(() => requireHoursConfirmed(settings, [sitting], [key])).not.toThrow();
  expect(() => requireHoursConfirmed(null, [sitting])).not.toThrow();
  expect(() =>
    requireHoursConfirmed({ ...settings, workSchedule: "{}" }, [sitting])
  ).not.toThrow();
  expect(() =>
    requireHoursConfirmed(settings, [
      { start: "2027-02-01T00:00:00Z", end: "2027-02-01T02:00:00Z" },
    ])
  ).not.toThrow();
});

// This used to judge in the zone the sitting was booked in, so a sitting that kept its old zone after the
// artist moved was judged on another clock than the free times and the artist's own screens.
it("judges hours on the artist's saved clock, whatever zone a sitting carries", () => {
  const moved = { ...settings, timeZone: "Australia/Sydney" };
  // Monday 4:00 to 6:00 pm in Sydney during daylight saving, which is 3:00 to 5:00 pm in Brisbane.
  const late = {
    start: "2027-02-01T05:00:00.000Z",
    end: "2027-02-01T07:00:00.000Z",
    timeZone: "Australia/Brisbane",
  };
  expect(() => requireHoursConfirmed(moved, [late])).toThrow(
    "Ends 1 h after you close at 5:00 pm"
  );
  expect(() => requireHoursConfirmed(settings, [late])).not.toThrow();
  // Monday 9:00 to 11:00 am in Sydney is what the slot finder proposes; it must not ask.
  expect(() =>
    requireHoursConfirmed(moved, [
      { start: "2027-01-31T22:00:00.000Z", end: "2027-02-01T00:00:00.000Z" },
    ])
  ).not.toThrow();
  // a saved zone that cannot be read falls back to the default
  expect(() =>
    requireHoursConfirmed({ ...settings, timeZone: "Not/AZone" }, [sitting])
  ).toThrow("Ends 1 h after you close at 5:00 pm");
});

it("sends the per-sitting detail to the client in the error data", async () => {
  const app = router({
    book: publicProcedure
      .input(confirmedOutsideHoursInput)
      .mutation(({ input }) => {
        requireHoursConfirmed(
          settings,
          [{ ...sitting, sessionIndex: 3 }],
          input
        );
        return "booked";
      }),
  });
  const call = async (input?: string[]) => {
    const response = await fetchRequestHandler({
      endpoint: "/trpc",
      router: app,
      createContext: () => ({ user: null, req: {}, res: {} }) as any,
      req: new Request("http://localhost/trpc/book", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(superjson.serialize(input)),
      }),
    });
    return superjson.deserialize<any>(
      await response.json().then(body => body.error ?? body.result.data)
    );
  };
  const error = await call();
  expect(error.data.code).toBe("PRECONDITION_FAILED");
  expect(error.message).toContain("outside your business hours");
  expect(outsideHoursFromError(error)).toMatchObject([
    { key, reason: "hours", minutesAfter: 60, sessionIndex: 3 },
  ]);
  expect(await call([key])).toBe("booked");
});

describe("client-started writes", () => {
  // Monday 4:00–6:00 pm in Sydney during daylight saving, which is 3:00–5:00 pm in Brisbane.
  const sydney = {
    start: "2027-02-01T05:00:00.000Z",
    end: "2027-02-01T07:00:00.000Z",
  };

  it("judges the time on the artist's saved clock, whatever zone the client is in", () => {
    // inside the artist's Brisbane hours, though it is after 5 pm on a Sydney clock
    expect(() => requireWithinArtistHours(settings, [sydney])).not.toThrow();
    // the same wall clock in a client's zone does not count: only the instant does
    expect(() => requireWithinArtistHours(settings, [sitting])).toThrow(
      OUTSIDE_ARTIST_HOURS
    );
    // with a Sydney artist the same instant is past closing
    expect(() =>
      requireWithinArtistHours({ ...settings, timeZone: "Australia/Sydney" }, [
        sydney,
      ])
    ).toThrow(OUTSIDE_ARTIST_HOURS);
  });

  it("accepts no confirmations and refuses with a calm precondition", () => {
    // a caller cannot slip a confirmation or a zone through: the function takes neither
    const extra = [[key], "Australia/Perth"] as const;
    expect(() =>
      (requireWithinArtistHours as (...args: unknown[]) => void)(
        settings,
        [sitting],
        ...extra
      )
    ).toThrow(OUTSIDE_ARTIST_HOURS);
    let caught: unknown = null;
    try {
      requireWithinArtistHours(settings, [sitting]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: "PRECONDITION_FAILED",
      message: OUTSIDE_ARTIST_HOURS,
    });
    // no per-sitting detail: that belongs to the artist's confirmation flow
    expect(outsideHoursFromError(caught)).toBeNull();
  });

  it("refuses nothing when hours were never set up, and reads an unknown zone as the default", () => {
    expect(() => requireWithinArtistHours(null, [sitting])).not.toThrow();
    expect(() =>
      requireWithinArtistHours({ ...settings, workSchedule: "{}" }, [sitting])
    ).not.toThrow();
    // a closed day refuses too
    expect(() =>
      requireWithinArtistHours(settings, [
        { start: "2027-02-02T00:00:00Z", end: "2027-02-02T02:00:00Z" },
      ])
    ).toThrow(OUTSIDE_ARTIST_HOURS);
    // an unreadable saved zone falls back to Brisbane, never to the caller's
    expect(() =>
      requireWithinArtistHours({ ...settings, timeZone: "Not/AZone" }, [sydney])
    ).not.toThrow();
  });
});
