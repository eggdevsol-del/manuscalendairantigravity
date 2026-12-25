// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const here = join(process.cwd(), "client/src/features/client-profile");

/** The main button colour is white on most wallpapers, so white words on it cannot be read. */
describe("main buttons in Discover's Home tab and map", () => {
  it("never fixes white words on the main button colour", () => {
    const wrong = readdirSync(here)
      .filter(name => name.endsWith(".tsx") && !name.includes(".test."))
      .flatMap(name =>
        readFileSync(join(here, name), "utf8")
          .split("\n")
          .filter(line => /\bbg-primary(?![\w/-])/.test(line))
          .filter(line => /\btext-white\b/.test(line))
          .map(line => `${name}: ${line.trim()}`)
      );
    expect(wrong).toEqual([]);
  });

  it("lets a main button's icon take the button's own colour on a dark card", () => {
    const css = readFileSync(
      join(process.cwd(), "client/src/index.css"),
      "utf8"
    );
    expect(css).toMatch(
      /\[class\*="bg-\[#111\]"\] \.bg-primary svg \{\s*color: inherit !important;/
    );
  });
});
