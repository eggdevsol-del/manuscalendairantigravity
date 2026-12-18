import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_ROUTE_SEGMENTS, RESERVED_SLUGS } from "@shared/publicSlug";

describe("artist onboarding routing contract", () => {
  it("routes by the shared list of app routes", () => {
    const app = readFileSync("client/src/App.tsx", "utf8");
    expect(app).toMatch(
      /import \{ APP_ROUTE_SEGMENTS \} from "@shared\/publicSlug"/
    );
    expect(app).toMatch(/const KNOWN_APP_ROUTES = APP_ROUTE_SEGMENTS;/);
  });

  it("reserves the setup redirect destination before public artist slug routing", () => {
    const gate = readFileSync(
      "client/src/features/onboarding/ArtistSetupGate.tsx",
      "utf8"
    );
    const destinations = Array.from(
      gate.matchAll(/<Redirect to="([^"]+)"/g),
      m => m[1]
    );
    expect(destinations).toContain("/artist-setup");
    for (const destination of destinations)
      expect(APP_ROUTE_SEGMENTS.has(destination.slice(1))).toBe(true);
    expect(APP_ROUTE_SEGMENTS.has("bank-payouts")).toBe(true);
  });

  it("reserves every page the role shells serve, so none opens the public artist page", () => {
    const missing: string[] = [];
    for (const shell of ["ArtistRoutes", "ClientShell", "MerchantShell"]) {
      const source = readFileSync(`client/src/shells/${shell}.tsx`, "utf8");
      for (const [, first] of source.matchAll(/path="\/([a-z0-9-]+)/g))
        if (!APP_ROUTE_SEGMENTS.has(first)) missing.push(`${shell}: /${first}`);
    }
    expect(missing).toEqual([]);
  });

  it("lets no artist take an app route or a top-level public page as a link name", () => {
    const app = readFileSync("client/src/App.tsx", "utf8");
    for (const route of APP_ROUTE_SEGMENTS)
      expect(RESERVED_SLUGS.has(route), route).toBe(true);
    // every fixed top-level page App.tsx serves before the artist catch-all
    const fixed = new Set(
      Array.from(app.matchAll(/<Route path="\/([a-z0-9-]+)/g), m => m[1])
    );
    for (const first of fixed)
      expect(RESERVED_SLUGS.has(first), `/${first}`).toBe(true);
  });
});
