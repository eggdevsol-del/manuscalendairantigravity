// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  APP_ROUTE_SEGMENTS,
  RESERVED_SLUGS,
  normalisePublicSlug,
  slugProblem,
} from "./publicSlug";

describe("link names", () => {
  it("are trimmed and lower case", () => {
    expect(normalisePublicSlug("  Mika-Ink ")).toBe("mika-ink");
  });

  it("take letters, numbers and single hyphens inside", () => {
    for (const slug of ["mika", "mika-ink", "ink2", "a1b", "x".repeat(50)])
      expect(slugProblem(slug), slug).toBeNull();
  });

  it("refuse the wrong shape", () => {
    for (const slug of [
      "",
      "ab",
      "x".repeat(51),
      "-mika",
      "mika-",
      "mika--ink",
      "Mika",
      "mika ink",
      "mika_ink",
      "mïka",
    ])
      expect(slugProblem(slug), slug).toBe("format");
  });

  it("refuse every app route and the public pages beside artist pages", () => {
    for (const slug of APP_ROUTE_SEGMENTS)
      expect(slugProblem(slug), slug).toBe("reserved");
    for (const slug of [
      "settings",
      "book",
      "start",
      "studio",
      "pay",
      "deposit",
      "balance",
      "shop",
      "events",
      "api",
      "login",
    ]) {
      expect(RESERVED_SLUGS.has(slug), slug).toBe(true);
      expect(slugProblem(slug), slug).toBe("reserved");
    }
  });
});
