// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(new URL(name, import.meta.url), "utf8");

/**
 * The server's error formatter replaces every INTERNAL_SERVER_ERROR message, and a plain Error is
 * one. A refusal the client should read is a TRPCError with its own code. Only genuine faults stay
 * plain: a missing database, a lead that could not be made, and the public URL check that belongs
 * to the slug settings work.
 */
const ALLOWED = [
  'throw new Error("Database connection failed")',
  'throw new Error("Database unavailable.")',
  'throw new Error("Client user not found")',
  'throw new Error("Failed to create lead")',
  'throw new Error("This URL is already taken")',
];

function plainThrows(source: string): string[] {
  const found: string[] = [];
  const pattern = /throw new Error\(/g;
  for (let hit = pattern.exec(source); hit; hit = pattern.exec(source)) {
    let depth = 0;
    let end = hit.index + "throw new Error".length;
    for (; end < source.length; end++) {
      if (source[end] === "(") depth++;
      else if (source[end] === ")" && --depth === 0) break;
    }
    found.push(source.slice(hit.index, end + 1).replace(/\s+/g, " "));
  }
  return found;
}

describe("refusals clients can read", () => {
  it("funnel.ts throws plain errors only for genuine faults", () => {
    const unexpected = plainThrows(read("./funnel.ts")).filter(
      line => !ALLOWED.includes(line)
    );
    expect(unexpected).toEqual([]);
  });

  it("the booking request service refuses with codes", () => {
    const source = read("../services/consultationService.ts");
    for (const words of [
      "Choose another artist to send a booking request.",
      "This artist is not available for booking requests.",
    ])
      expect(plainThrows(source).some(line => line.includes(words))).toBe(
        false
      );
  });

  it("finds a plain throw spread over lines", () => {
    expect(plainThrows('throw new Error(\n  "Lead not found"\n);')).toEqual([
      'throw new Error( "Lead not found" )',
    ]);
  });
});
