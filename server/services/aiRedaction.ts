/**
 * What the AI provider must never be sent: links, email addresses, phone, account and card numbers,
 * social names and street addresses that people type into messages. Every AI prompt built from what
 * people wrote goes through withoutContactDetails first, and names the writers "Artist", "Client" or
 * "Person 1", never by their user id.
 *
 * It works on patterns, so it cannot catch everything: a surname, or an address with no street number,
 * still gets through. The Privacy Policy says so (client/src/app-v3/pages/Legal.tsx); change both together.
 */

/** Six or more digits in a run, with the spaces, dots, dashes and brackets people put in numbers. */
const DIGIT_RUN = /\+?\(?\d[\d\s().-]{4,}\d/g;
const LINK = /\b(?:https?:\/\/|www\.)\S+/gi;
/** A web address typed without its https: "instagram.com/ada", "ada-ink.com.au". */
const BARE_LINK =
  /\b(?:[a-z0-9-]+\.)+(?:com|net|org|au|nz|io|app)\b(?:\/\S*)?|\b(?:[a-z0-9-]+\.)+(?:me|co|ly|ee|link)\/\S+/gi;
const EMAIL = /\S+@\S+\.\S+/g;
/** "@ada.ink", as people give an Instagram name. */
const HANDLE = /(^|[^\w@])@[a-z0-9_](?:[\w.]*\w)?/gi;
const STREET_NUMBER = String.raw`\b(?:(?:unit|apt|flat|level)\s*\d+[a-z]?,?\s*)?\d+[a-z]?(?:\s*[/-]\s*\d+[a-z]?)?,?\s+`;
/** "12 wallaby road": words that nearly always end a street name, in any case. */
const STREET = new RegExp(
  `${STREET_NUMBER}(?:[a-z][a-z'’-]*\\s+){1,3}(?:street|road|avenue|crescent|parade|terrace|highway|boulevard|rd|ave|cres|tce|hwy|pde|blvd)\\b\\.?`,
  "gi"
);
/** "12 Wallaby Way": words with other meanings count only when the whole name has capitals. */
const NAMED_STREET =
  /\b\d+[A-Za-z]?(?:\s*[/-]\s*\d+[A-Za-z]?)?,?\s+(?:[A-Z][A-Za-z'’-]*\s+){1,3}(?:St|Dr|Drive|Lane|Ln|Way|Place|Pl|Court|Ct|Close|Cl)\b\.?/g;

export const withoutContactDetails = (text: string): string =>
  text
    .replace(LINK, "[link]")
    .replace(EMAIL, "[email]")
    .replace(BARE_LINK, "[link]")
    .replace(HANDLE, "$1[social name]")
    .replace(STREET, "[address]")
    .replace(NAMED_STREET, "[address]")
    .replace(DIGIT_RUN, run =>
      (run.match(/\d/g) ?? []).length >= 6 ? "[number]" : run
    )
    .replace(/\s+/g, " ")
    .trim();
