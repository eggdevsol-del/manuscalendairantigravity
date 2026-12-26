// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isSealed,
  openSecret,
  sealSecret,
  secretBoxAvailable,
} from "./secretBox";

beforeEach(() => vi.stubEnv("STORE_CREDENTIALS_KEY", "k".repeat(32)));
afterEach(() => vi.unstubAllEnvs());

describe("secret box", () => {
  it("opens only what it sealed, for the same row", () => {
    const sealed = sealSecret("shpss_example", "shopify:1");
    expect(sealed).not.toContain("shpss_example");
    expect(isSealed(sealed)).toBe(true);
    expect(sealSecret("shpss_example", "shopify:1")).not.toBe(sealed);
    expect(openSecret(sealed, "shopify:1")).toBe("shpss_example");
    expect(() => openSecret(sealed, "shopify:2")).toThrow("cannot be opened");
  });
  it("refuses a changed value and another key", () => {
    const sealed = sealSecret("value", "shopify:1");
    const last = sealed.at(-1) === "A" ? "Q" : "A";
    expect(() => openSecret(sealed.slice(0, -1) + last, "shopify:1")).toThrow(
      "cannot be opened"
    );
    expect(() => openSecret("enc:v9:abc", "shopify:1")).toThrow();
    vi.stubEnv("STORE_CREDENTIALS_KEY", "z".repeat(32));
    expect(() => openSecret(sealed, "shopify:1")).toThrow("cannot be opened");
  });
  it("saves nothing without a long enough key", () => {
    for (const key of ["", "short"]) {
      vi.stubEnv("STORE_CREDENTIALS_KEY", key);
      expect(secretBoxAvailable()).toBe(false);
      expect(() => sealSecret("value", "x")).toThrow("not set up");
    }
  });
});
