import { expect, it } from "vitest";
import { linkSentWords, reachOf, requestedWords } from "./paymentLinkReach";

const reach = (over = {}) => ({
  conversation: false,
  email: false,
  alert: false,
  ...over,
});

it("names only the ways that were really used", () => {
  expect(linkSentWords("Sam", reach({ conversation: true }))).toBe(
    "Payment link sent to Sam in your conversation"
  );
  expect(
    linkSentWords("Sam", reach({ conversation: true, alert: true }), true)
  ).toBe("Fresh link sent to Sam in your conversation and as an alert");
  expect(
    requestedWords(
      "A$620.40",
      "Sam",
      reach({ conversation: true, email: true, alert: true })
    )
  ).toBe(
    "A$620.40 requested from Sam in your conversation, by email and as an alert"
  );
});

it("says plainly when nobody was told", () => {
  expect(linkSentWords("Sam", reach())).toBe(
    "Payment link made, but Sam was not told. Contact them yourself"
  );
  expect(requestedWords("A$620.40", "Sam", reach())).toBe(
    "Link made for A$620.40, but Sam was not told. Contact them yourself"
  );
});

it("claims no way at all for an answer that names none", () => {
  expect(reachOf({ success: true })).toBeUndefined();
  expect(reachOf(null)).toBeUndefined();
  expect(linkSentWords("Sam", undefined)).toBe("Payment link made for Sam");
});
