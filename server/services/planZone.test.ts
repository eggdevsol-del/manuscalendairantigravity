// @vitest-environment node
import { describe, expect, it } from "vitest";
import { planZone, withPlanZone } from "./planZone";

describe("the zone a plan is read on", () => {
  const saved = JSON.stringify({ scheduling: { timeZone: "Australia/Perth" } });
  it("is the saved one, else the artist's", () => {
    expect(planZone(saved, "Pacific/Auckland")).toBe("Australia/Perth");
    for (const none of [
      null,
      "{}",
      "not json",
      '{"scheduling":{"timeZone":"Mars/Base"}}',
    ])
      expect(planZone(none, "Pacific/Auckland")).toBe("Pacific/Auckland");
  });
  it("is filled in for the screens only when none was saved", () => {
    const kept = { id: 1, metadata: saved };
    expect(withPlanZone(kept, "Pacific/Auckland")).toBe(kept);
    const filled = withPlanZone(
      { id: 1, metadata: '{"status":"pending"}' },
      "Pacific/Auckland"
    );
    expect(JSON.parse(filled.metadata!)).toEqual({
      status: "pending",
      scheduling: { timeZone: "Pacific/Auckland" },
    });
  });
});
