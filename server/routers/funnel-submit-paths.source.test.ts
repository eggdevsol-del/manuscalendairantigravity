// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./funnel.ts", import.meta.url), "utf8");
const rest = readFileSync(
  new URL("../_core/publicFunnelRoutes.ts", import.meta.url),
  "utf8"
);
const consultations = readFileSync(
  new URL("../services/consultationService.ts", import.meta.url),
  "utf8"
);

/** The body of one tRPC procedure in funnel.ts, up to the next procedure. */
function procedure(name: string): string {
  const start = source.indexOf(`  ${name}: publicProcedure`);
  expect(start).toBeGreaterThan(-1);
  const next = source
    .slice(start + 1)
    .search(/\n  [a-zA-Z]+: [a-zA-Z]+Procedure/);
  return next === -1
    ? source.slice(start)
    : source.slice(start, start + 1 + next);
}

describe("public booking submit paths", () => {
  it("no longer has the unchecked submitFunnel procedure", () => {
    expect(source).not.toMatch(/\bsubmitFunnel\b/);
  });

  it("funnel.submitPublicBooking checks the pause after the replay and before its first write", () => {
    const body = procedure("submitPublicBooking");
    const guard = body.indexOf("assertTakingRequests(settings)");
    expect(guard).toBeGreaterThan(-1);
    // a retry of a request already sent is answered first
    expect(body.indexOf("if (previous?.conversationId")).toBeLessThan(guard);
    expect(body.indexOf("db.insert(")).toBeGreaterThan(guard);
    expect(body.indexOf("db\n          .update(")).toBeGreaterThan(guard);
  });

  it("POST /api/public/funnel/submit checks the pause after reading settings and before the session write", () => {
    const start = rest.indexOf('app.post("/api/public/funnel/submit"');
    const body = rest.slice(start);
    const guard = body.indexOf("if (!takingRequests(settings))");
    expect(guard).toBeGreaterThan(-1);
    expect(body.indexOf("db.query.artistSettings.findFirst")).toBeLessThan(
      guard
    );
    expect(body.indexOf("funnelSessions")).toBeGreaterThan(guard);
    expect(body.indexOf(".insert(")).toBeGreaterThan(guard);
    expect(body).toContain('code: "requests_paused"');
  });

  it("consultations.create checks the pause for someone new, under the artist's lock", () => {
    const lock = consultations.indexOf('.for("update")');
    const guard = consultations.indexOf("!takingRequests(settings)");
    expect(lock).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(lock);
    // the only way past it is real history with the artist, never an empty thread
    expect(
      consultations.indexOf("await knownToArtist(", guard)
    ).toBeGreaterThan(guard);
    expect(
      consultations.indexOf("message: REQUESTS_PAUSED", guard)
    ).toBeGreaterThan(guard);
    expect(consultations.indexOf(".insert(")).toBeGreaterThan(guard);
  });

  it("funnel.submitPublicBooking reads a picked time's openings before its transaction and the artist's lock", () => {
    const body = procedure("submitPublicBooking");
    const read = body.indexOf("await pickedOpening(input)");
    expect(read).toBeGreaterThan(-1);
    expect(read).toBeLessThan(body.indexOf("withDatabaseTransaction("));
    expect(read).toBeLessThan(body.indexOf('.for("update")'));
    // under the lock, only the database check
    expect(body).not.toContain("currentOpening(");
    expect(body.indexOf("openingStillFree(")).toBeGreaterThan(
      body.indexOf("assertTakingRequests(settings)")
    );
  });
});
