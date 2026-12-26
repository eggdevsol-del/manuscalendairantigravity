import { expect, it } from "vitest";
import { trackingLink } from "./carriers";
import { deliveryLines } from "./deliveryAddress";

it("links a tracking number only for a carrier it knows, and never lets one change the address", () => {
  const link = trackingLink("Australia Post", "AB 1/../?x=1");
  const url = new URL(link!);
  expect(url.protocol).toBe("https:");
  expect(url.hostname).toMatch(/auspost\.com\.au$/);
  expect(link).not.toContain("?x=1");
  expect(trackingLink("Bob's Vans", "AB1")).toBeNull();
  expect(trackingLink("Australia Post", "")).toBeNull();
  expect(trackingLink(null, "AB1")).toBeNull();
});
it("reads an address however the checkout stored it, and says when there is none", () => {
  const lines = ["Sam", "1 A St", "Perth WA 6000", "AU"];
  const address = {
    line1: "1 A St",
    city: "Perth",
    state: "WA",
    postal_code: "6000",
    country: "AU",
  };
  expect(deliveryLines(JSON.stringify({ name: "Sam", address }), null)).toEqual(
    lines
  );
  expect(
    deliveryLines(JSON.stringify({ name: "Sam", ...address }), null)
  ).toEqual(lines);
  expect(deliveryLines("not json", "Sam")).toBeNull();
});
