// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const here = join(process.cwd(), "client/src/features/client-profile");
const css = readFileSync(join(here, "artistMap.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  ""
);
const map = readFileSync(join(here, "ArtistMapOverlay.tsx"), "utf8");
const SOLID = "rgb(var(--sheet-rgb))";

/** The background of the rule whose selector ends as given. */
const background = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(m => m[1].trim() === selector)
    .map(m => /background:\s*([^;]+);/.exec(m[2])?.[1])[0];

/** Map tiles can be any colour, so words on them need the wallpaper's whole sheet colour behind. */
describe("what is drawn over the artist map", () => {
  it("sits on the solid sheet colour: bars and key, search box, styles", () => {
    expect(background(".am-map .am-solid")).toBe(SOLID);
    expect(
      background(".tf-root.am-map .am-search .tf-input.tf-input.tf-input")
    ).toBe(SOLID);
    expect(
      background('.tf-root.am-map .am-styles .tf-chip[aria-pressed="false"]')
    ).toBe(SOLID);
    for (const part of ["am-bar", "am-key", "am-note", "am-picked"])
      expect(map).toContain(`am-solid ${part}`);
  });

  it("is never see-through", () => {
    expect(css).not.toMatch(
      /rgba\(|color-mix|backdrop-filter|opacity|gradient/
    );
    expect(map).not.toMatch(/\bbg-[\w[\]-]+\/\d+|backdrop-blur|bg-gradient/);
  });
});
