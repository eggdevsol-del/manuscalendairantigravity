import { describe, expect, it } from "vitest";
import { formatAud } from "@/app-v3/flow/money";
import {
  bookingDate,
  bookingTime,
  formLabel,
  money,
  statusLabel,
} from "./bookingPresentation";

describe("form labels", () => {
  it("say what the client has to do, apart from a booking's own status", () => {
    expect(formLabel("pending")).toBe("To sign");
    expect(formLabel("signed")).toBe("Signed");
    expect(statusLabel("pending")).toBe("Awaiting confirmation");
  });
});

describe("money", () => {
  it("writes Australian dollars as A$, as the Flow screens do", () => {
    expect(money(15051)).toBe("A$150.51");
    expect(money(15051, "AUD")).toBe("A$150.51");
    expect(money(15051, "aud")).toBe("A$150.51");
    expect(money(1293600)).toBe("A$12,936.00");
    expect(money(0)).toBe("A$0.00");
    expect(money(-2500)).toBe("-A$25.00");
  });

  it("is the same text as formatAud", () => {
    for (const cents of [1, 99, 100, 80000, 123456789])
      expect(money(cents)).toBe(formatAud(cents));
  });

  it("never writes another currency as a bare dollar sign", () => {
    expect(money(4000, "NZD")).toBe("NZ$40.00");
    expect(money(-4000, "NZD")).toBe("-NZ$40.00");
    expect(money(4000, "EUR")).toBe("EUR 40.00");
  });
});

describe("booking times", () => {
  it("reads a stored UTC time in the sitting's own time zone", () => {
    expect(bookingTime("2026-12-24 00:00:00", "Australia/Sydney")).toBe(
      "11:00"
    );
    expect(bookingDate("2026-12-24T00:00:00Z", "Australia/Brisbane")).toMatch(
      /Thu,? 24 Dec,? 10:00/
    );
  });
});
