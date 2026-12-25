import { describe, expect, it } from "vitest";
import { typedInstant } from "./typedTime";

describe("typedInstant", () => {
  it("reads a typed time on the artist's clock", () => {
    expect(typedInstant("2027-01-09T10:00", "Australia/Sydney")).toBe(
      "2027-01-08T23:00:00.000Z"
    );
    expect(typedInstant("2027-01-09T10:00", "Australia/Brisbane")).toBe(
      "2027-01-09T00:00:00.000Z"
    );
  });

  it.each(["", "12026-02-15T09:00", "2026-13-40T09:00", "tomorrow"])(
    "gives null for %j instead of throwing",
    value => expect(typedInstant(value, "Australia/Sydney")).toBeNull()
  );
});
