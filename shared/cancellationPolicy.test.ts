import { describe, expect, it } from "vitest";
import {
  DEFAULT_CANCELLATION_POLICY,
  cancellationPolicyOf,
  cleanPolicyText,
} from "./cancellationPolicy";

const standard = { text: "Deposits are non-refundable.", custom: false };

describe("cancellationPolicyOf", () => {
  it("is the standard line when nothing is written, it is blank or it is turned off", () => {
    for (const row of [
      null,
      undefined,
      { content: "", enabled: 1 },
      { content: " \n ", enabled: 1 },
      { content: "My own words.", enabled: 0 },
      { content: "My own words.", enabled: false },
      { content: DEFAULT_CANCELLATION_POLICY, enabled: 1 },
    ])
      expect(cancellationPolicyOf(row)).toEqual(standard);
  });
  it("is the artist's own words otherwise", () => {
    expect(
      cancellationPolicyOf({ content: " Two weeks' notice, please. " })
    ).toEqual({ text: "Two weeks' notice, please.", custom: true });
  });
});

describe("cleanPolicyText", () => {
  it("keeps lines and drops control, hidden and reordering characters", () => {
    expect(
      cleanPolicyText("One\r\nTwo\u0000\u202E  \n\n\n\nThree\u200B\tfour")
    ).toBe("One\nTwo\n\nThree four");
  });
  it("leaves markup as the plain characters it is", () => {
    expect(cleanPolicyText("<b>No</b> refunds")).toBe("<b>No</b> refunds");
  });
});
