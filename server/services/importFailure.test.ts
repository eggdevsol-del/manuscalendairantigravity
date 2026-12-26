import { describe, expect, it } from "vitest";
import { importFailureText } from "./importFailure";

describe("importFailureText", () => {
  it.each([
    [
      "Invalid Shopify Access Token. Please verify your permissions.",
      /connection/,
    ],
    [
      "The saved Shopify connection cannot be opened.",
      /Connect your store again/,
    ],
    ["Shopify request failed (429).", /could not read the store/],
    ["Import exceeds 2,500 products.", /too many products/],
    ["Private network addresses are not allowed.", /public web address/],
    ["Product has an invalid variant or price.", /could not be read/],
  ])("says what %s means", (error, words) => {
    expect(importFailureText(error)).toMatch(words);
  });
  it("never repeats what it does not know", () => {
    for (const error of [
      "Failed query: insert into products params: private@example.test",
      "fetch failed",
      "connect ECONNREFUSED 10.0.0.4:3306",
      "",
      null,
    ])
      expect(importFailureText(error)).toBe(
        "The import did not finish. Try again in a few minutes."
      );
  });
});
