import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { WALLPAPERS } from "../design/wallpaper";

const read = (file: string) =>
  readFileSync(resolve(__dirname, file), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    ""
  );
const tokens = read("../design/ios-modern.css");
const kit = read("./flow.css");

/** The declarations of the block whose selector list includes `selector`. */
function block(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(",").map(s => s.trim());
    if (!selectors.includes(selector)) continue;
    for (const d of m[2].split(";")) {
      const i = d.indexOf(":");
      if (i > 0)
        out[d.slice(0, i).trim()] = d
          .slice(i + 1)
          .trim()
          .replace(/\s+/g, " ");
    }
  }
  return out;
}

const hex = (c: string) => {
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  if (!m) throw new Error(`not a hex colour: ${c}`);
  return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16));
};
const rgb = (c: string) => c.split(",").map(n => Number(n.trim()));
const luminance = (c: number[]) => {
  const [r, g, b] = c.map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const over = (fg: number[], alpha: number, bg: number[]) =>
  fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));
const alphaOf = (value: string) => Number(/,\s*([0-9.]+)\)$/.exec(value)![1]);

const commons = block(tokens, "[data-wall]");
const themes = WALLPAPERS.map(w => {
  const own = block(tokens, `[data-wall="${w.id}"]`);
  return { id: w.id, name: w.name, own, all: { ...commons, ...own } };
});

describe("wallpaper tokens", () => {
  it("has a token block for each of the eight wallpapers", () => {
    expect(WALLPAPERS.map(w => w.name)).toEqual([
      "Midnight",
      "Ocean",
      "Sunset",
      "Forest",
      "Rose",
      "Dawn",
      "Dark",
      "White",
    ]);
    for (const t of themes) {
      for (const name of [
        "--w1",
        "--w2",
        "--w3",
        "--w4",
        "--glow1",
        "--glow2",
        "--glow-a",
        "--tf-accent",
        "--tf-on-accent",
        "--tf-accent-rgb",
        "--glass-rgb",
        "--wall-scrim",
        "--glass-scrim",
        "--sheet-rgb",
        "--glass-flat",
        "--glass-strong-flat",
      ]) {
        expect(t.own[name], `${t.id} ${name}`).toBeTruthy();
      }
    }
  });

  it("keeps the picker's preview colours in step with the tokens", () => {
    for (const w of WALLPAPERS) {
      const own = block(tokens, `[data-wall="${w.id}"]`);
      for (const stop of ["--w1", "--w2", "--w3", "--w4"]) {
        expect(w.background, `${w.id} ${stop}`).toContain(own[stop]);
      }
      expect(w.accent).toBe(own["--tf-accent"]);
      expect(w.ink).toBe({ ...commons, ...own }["--ink"]);
      expect(w.scheme).toBe({ ...commons, ...own }["--tf-scheme"]);
    }
  });

  it("drives the older iOS Modern tokens from the wallpaper on every theme", () => {
    expect(commons["--wall-acc"]).toBe("var(--tf-accent)");
    expect(commons["--wall-deep"]).toBe("rgb(var(--sheet-rgb))");
    expect(commons["--wall-base"]).toBe("var(--w1)");
    expect(commons["--wall"]).toContain("var(--tf-wall)");
    expect(commons["--glass"]).toBe("var(--glass-flat)");
    const legacy = block(tokens, "html:root.dark");
    expect(legacy["--v3-ink"]).toBe("var(--ink)");
    expect(legacy["--foreground"]).toBe("var(--ink)");
    expect(legacy["--v3-muted"]).toBe("var(--ink-2)");
    expect(legacy["--primary"]).toBe("var(--tf-solid)");
    expect(legacy["color-scheme"]).toBe("var(--tf-scheme)");
  });

  it("never paints Dark pure black, and makes White light with dark ink", () => {
    const dark = themes.find(t => t.id === "graphite")!;
    for (const stop of ["--w1", "--w2", "--w3", "--w4"]) {
      const l = luminance(hex(dark.own[stop]));
      expect(l).toBeGreaterThan(0.004);
      expect(l).toBeLessThan(0.03);
    }
    const white = themes.find(t => t.id === "white")!;
    for (const stop of ["--w1", "--w2", "--w3", "--w4"]) {
      expect(luminance(hex(white.own[stop]))).toBeGreaterThan(0.85);
    }
    expect(luminance(hex(white.all["--ink"]))).toBeLessThan(0.02);
    expect(white.all["--tf-scheme"]).toBe("light");
  });

  it("passes 4.5:1 for ink and second ink on the wallpaper, on cards and on wells, on every theme", () => {
    for (const t of themes) {
      const ink = rgb(t.all["--ink-rgb"]);
      const ink2 = alphaOf(t.all["--ink-2"]);
      const wallScrim = Number(t.all["--wall-scrim"]);
      const glassScrim = Number(t.all["--glass-scrim"]);
      const glassRgb = rgb(t.all["--glass-rgb"]);
      const glassA = Number(t.all["--glass-strong-a"]);
      // the hardest case: each gradient stop with the centre of either drifting light right over it
      const glowA = Number(t.own["--glow-a"]);
      for (const [stop, glowName] of [
        ["--w1", "--glow1"],
        ["--w2", "--glow1"],
        ["--w3", "--glow1"],
        ["--w4", "--glow1"],
        ["--w1", "--glow2"],
        ["--w2", "--glow2"],
        ["--w3", "--glow2"],
        ["--w4", "--glow2"],
      ] as const) {
        const lit = over(hex(t.own[glowName]), glowA, hex(t.own[stop]));
        const wall = over([0, 0, 0], wallScrim, lit);
        const card = over(glassRgb, glassA, over([0, 0, 0], glassScrim, wall));
        for (const [where, bg] of [
          ["wall", wall],
          ["card", card],
        ] as const) {
          expect(
            contrast(ink, bg),
            `${t.id} ink on ${where} ${stop}`
          ).toBeGreaterThanOrEqual(4.5);
          expect(
            contrast(over(ink, ink2, bg), bg),
            `${t.id} ink-2 on ${where} ${stop}`
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(
        contrast(hex(t.own["--tf-on-accent"]), hex(t.own["--tf-accent"])),
        `${t.id} on-accent`
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(hex(t.all["--tf-on-solid"]), hex(t.all["--tf-solid"])),
        `${t.id} on-solid`
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps status colours readable as text on White cards and wells", () => {
    const white = themes.find(t => t.id === "white")!;
    const ink = rgb(white.all["--ink-rgb"]);
    const card = [255, 255, 255];
    const well = over(ink, 0.055, hex(white.own["--w4"]));
    for (const name of ["--paid", "--waiting", "--attention"]) {
      const colour = hex(white.all[name]);
      expect(contrast(colour, card), name).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(colour, well),
        `${name} on a well`
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast([255, 255, 255], colour),
        `on ${name}`
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});

/** A wallpaper's own block: tokens for one wallpaper, on the page or on a preview inside it. */
const WALL_BLOCK = /^(html:root)?\[data-wall(="[a-z]+")?\]$/;

describe("kit styles", () => {
  it("scopes every rule under .tf-root, apart from tokens and the wallpaper itself", () => {
    const loose = [...kit.matchAll(/(^|\})\s*([^{}@]+)\{/g)]
      .flatMap(m => m[2].split(/,(?![^()]*\))/))
      .map(s => s.trim())
      .filter(
        s =>
          s &&
          !/^(from|to|\d+%)$/.test(s) &&
          !s.startsWith(".tf-root") &&
          !s.startsWith(":where(.tf-root)") &&
          !s.startsWith(".tf-wall") &&
          s !== "html:root" &&
          !WALL_BLOCK.test(s)
      );
    expect(loose).toEqual([]);
  });

  it("uses wallpaper blocks for tokens only", () => {
    for (const m of kit.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selectors = m[1].split(",").map(s => s.trim());
      if (!selectors.some(s => WALL_BLOCK.test(s))) continue;
      const names = m[2]
        .split(";")
        .map(d => d.split(":")[0].trim())
        .filter(Boolean);
      expect(names.filter(n => !n.startsWith("--"))).toEqual([]);
    }
  });

  it("takes text colour from tokens, never a fixed white or black", () => {
    const fixed = [...kit.matchAll(/(?:^|[;{\s])color:\s*([^;]+);/g)]
      .map(m => m[1].trim())
      .filter(v => !/^(var\(--[a-z0-9-]+\)|inherit|transparent)$/.test(v));
    expect(fixed).toEqual([]);
  });

  it("does not use the app's own --glass or --accent names", () => {
    expect(kit).not.toMatch(/var\(--(glass|glass-strong|accent)\)/);
  });

  it("stills the kit and the wallpaper for reduced motion", () => {
    const reduced = kit.slice(
      kit.indexOf("@media (prefers-reduced-motion: reduce)")
    );
    expect(reduced).toContain(".tf-wall .tf-glow");
    expect(reduced).toMatch(/animation:\s*none/);
    expect(reduced).toMatch(/transition-duration:\s*1ms !important/);
  });
  it("paints only primary actions white: quiet actions stay text, not a second white button", () => {
    const primary = Object.keys(
      Object.fromEntries(
        [...tokens.matchAll(/([^{}]+)\{[^{}]*background:\s*var\(--primary\)[^{}]*\}/g)].map(m => [m[1].trim(), 1])
      )
    ).find(s => s.startsWith(".v3-action:not("));
    expect(primary).toBeDefined();
    // the attribute the old rule excluded is never set on an action: the class is what marks quiet
    expect(primary).toContain(":not(.v3-action-quiet)");
    expect(block(tokens, ".v3-action.v3-action-quiet")).toMatchObject({
      background: "transparent",
    });
  });
});

describe("the older screens' colours", () => {
  const white = [255, 255, 255];
  const sheet = (t: (typeof themes)[number]) => rgb(t.all["--sheet-rgb"]);
  const deep = (t: (typeof themes)[number]) => {
    const c = t.all["--wall-acc-deep"];
    return c.startsWith("#") ? hex(c) : sheet(t);
  };

  it("deepens the accent enough for white words on every photo-like card", () => {
    const share =
      Number(
        /--tf-accent\)\s*([0-9.]+)%/.exec(commons["--wall-acc-start"])![1]
      ) / 100;
    for (const t of themes) {
      for (const end of [
        over(hex(t.all["--tf-accent"]), share, deep(t)),
        deep(t),
      ])
        expect(contrast(over(white, 0.8, end), end), t.id).toBeGreaterThan(4.5);
    }
    // no card starts from the bare accent, which is too pale for white
    expect(tokens).not.toMatch(
      /linear-gradient\([^;]*?,\s*var\(--(wall-acc|tf-accent)\),\s*var\(--wall-acc-deep\)/
    );
  });

  it("writes on the flat accent in the colour made for it", () => {
    for (const t of themes)
      expect(
        contrast(hex(t.all["--tf-on-accent"]), hex(t.all["--tf-accent"])),
        t.id
      ).toBeGreaterThan(4.5);
    for (const [, selector, body] of tokens.matchAll(/([^{}]+)\{([^{}]*)\}/g))
      if (/background:\s*var\(--(wall-acc|tf-accent)\);/.test(body))
        expect(body, selector.trim()).not.toMatch(
          /[\s;]color:\s*(#fff|#ffffff|white|var\(--on-photo\))/
        );
  });

  it("gives a danger button its own readable pair, and warnings a readable red", () => {
    const danger = block(tokens, ".v3-action.v3-action-danger");
    expect(danger).toMatchObject({
      background: "var(--attention)",
      color: "var(--on-attention)",
    });
    for (const t of themes) {
      const red = hex(t.all["--attention"]);
      expect(
        contrast(hex(t.all["--on-attention"]), red),
        `${t.id} button`
      ).toBeGreaterThan(4.5);
      expect(contrast(red, sheet(t)), `${t.id} words`).toBeGreaterThan(4.5);
    }
  });

  it("uses the wallpaper's ink for the legal draft note and a card with no bank", () => {
    expect(block(tokens, ".legal-draft").color).toBe("var(--v3-ink)");
    expect(block(tokens, ".iosm-bankcard.off").color).toBe("var(--v3-ink)");
  });

  it("changes no colour for people who ask for less motion", () => {
    const at = "@media (prefers-reduced-motion: reduce)";
    for (const part of tokens.split(at).slice(1)) {
      let depth = 0;
      let end = 0;
      for (; end < part.length; end++) {
        if (part[end] === "{") depth++;
        if (part[end] === "}" && --depth === 0) break;
      }
      expect(part.slice(0, end)).not.toMatch(/[\s;{]color:/);
    }
  });
});

describe("older pages inside a Flow sheet", () => {
  it("keep their own buttons, links, headings and inputs", () => {
    // every element reset skips .tf-legacy, whose styles sit in a layer these would beat
    const resets = [...kit.matchAll(/([^{}]+)\{/g)]
      .map(m => m[1].replace(/\s+/g, " ").trim())
      .filter(s =>
        /^:where\(\.tf-root\) :where\((button|a|h1|img|svg)/.test(s)
      );
    expect(resets.length).toBeGreaterThanOrEqual(6);
    for (const s of resets) expect(s).toContain(":not(.tf-legacy *)");
  });
});
