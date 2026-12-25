import { describe, expect, it } from "vitest";
import { requestType } from "./requestDetails";

describe("what a request was filed under", () => {
  it("never shows the stored name every public request gets", () => {
    expect(requestType("Tattoo Consultation")).toBeNull();
    expect(requestType(null)).toBeNull();
    expect(requestType(" ")).toBeNull();
  });
  it("keeps a type someone chose", () => {
    expect(requestType("half-sleeve")).toBe("half-sleeve");
  });
});
