// @vitest-environment node
import { describe, expect, it } from "vitest";
import { UNDERAGE_MESSAGE } from "../../shared/age";
import {
  ADD_DATE_OF_BIRTH,
  requireAdult,
  storedDateOfBirth,
} from "./clientAge";

// 10 am on 15 June 2026 in Brisbane is still 14 June in Los Angeles.
const now = new Date("2026-06-15T00:00:00Z");

describe("requireAdult", () => {
  it("uses the birthday on the account before anything typed", () => {
    expect(
      requireAdult({
        storedBirthday: "1990-04-02 00:00:00",
        typed: "2015-01-01",
        timeZone: "Australia/Brisbane",
        now,
      })
    ).toBe("1990-04-02");
  });

  it("reads the typed date when the account has none", () => {
    expect(
      requireAdult({
        storedBirthday: null,
        typed: " 1999-12-31 ",
        timeZone: "Australia/Brisbane",
        now,
      })
    ).toBe("1999-12-31");
  });

  it("asks for a date of birth when there is none, or only an unreal one", () => {
    for (const typed of [undefined, "", "2001-02-30", "31/12/1999"])
      expect(() =>
        requireAdult({
          storedBirthday: null,
          typed,
          timeZone: "Australia/Brisbane",
          now,
        })
      ).toThrow(
        expect.objectContaining({
          code: "BAD_REQUEST",
          message: ADD_DATE_OF_BIRTH,
        })
      );
  });

  it("refuses under 18 on the artist's date, the eve of the birthday included", () => {
    // 18 on 15 June 2026 in Brisbane, but still 14 June in Los Angeles
    expect(
      requireAdult({
        storedBirthday: null,
        typed: "2008-06-15",
        timeZone: "Australia/Brisbane",
        now,
      })
    ).toBe("2008-06-15");
    expect(() =>
      requireAdult({
        storedBirthday: null,
        typed: "2008-06-15",
        timeZone: "America/Los_Angeles",
        now,
      })
    ).toThrow(
      expect.objectContaining({
        code: "BAD_REQUEST",
        message: UNDERAGE_MESSAGE,
      })
    );
    // a stored birthday is held to the same rule
    expect(() =>
      requireAdult({
        storedBirthday: "2008-06-16 00:00:00",
        typed: "1990-01-01",
        timeZone: "Australia/Brisbane",
        now,
      })
    ).toThrow(expect.objectContaining({ message: UNDERAGE_MESSAGE }));
  });

  it("falls back to the default zone for an unknown one", () => {
    expect(
      requireAdult({
        storedBirthday: null,
        typed: "2008-06-15",
        timeZone: "Not/AZone",
        now,
      })
    ).toBe("2008-06-15");
  });
});

describe("storedDateOfBirth", () => {
  it("reads a real stored date only", () => {
    expect(storedDateOfBirth("1990-04-02 00:00:00")).toBe("1990-04-02");
    expect(storedDateOfBirth("1990-04-02")).toBe("1990-04-02");
    expect(storedDateOfBirth("0000-00-00 00:00:00")).toBeNull();
    expect(storedDateOfBirth(null)).toBeNull();
    expect(storedDateOfBirth(undefined)).toBeNull();
  });
});
