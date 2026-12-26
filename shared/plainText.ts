/** Store text as plain words: product names and descriptions arrive as HTML from other shops. */
const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  bull: "•",
  middot: "·",
  times: "×",
  deg: "°",
  micro: "µ",
  reg: "®",
  trade: "™",
  copy: "©",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
};

export const decodeEntities = (text: string) =>
  text.replace(
    /&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,8});/gi,
    (all, name) => {
      if (name[0] !== "#") return NAMED[name.toLowerCase()] ?? all;
      const code = /^#x/i.test(name)
        ? parseInt(name.slice(2), 16)
        : Number(name.slice(1));
      return code > 31 &&
        code <= 0x10ffff &&
        !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : " ";
    }
  );

export function plainText(html: unknown, max = 10000): string {
  if (typeof html !== "string") return "";
  const text = decodeEntities(
    html
      .slice(0, 500000)
      .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
      .replace(/<[^>]*>?/g, "")
  );
  return text
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max)
    .trim();
}

/** One line, for names. */
export const plainLine = (html: unknown, max = 255) =>
  plainText(html, 2000).replace(/\s+/g, " ").slice(0, max).trim();
