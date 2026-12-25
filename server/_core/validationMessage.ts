import type { ZodError } from "zod";

type Issue = ZodError["issues"][number];

/** Fields whose own name would not read as a person would say it. */
const FIELD_WORDS: Record<string, string> = {
  abn: "ABN",
  nzbn: "NZBN",
  bsb: "BSB",
  birthday: "date of birth",
  clientBirthdate: "date of birth",
  bio: "about you",
  accessToken: "token",
  shopUrl: "store domain",
  businessCountry: "country",
  startsAt: "start time",
  endsAt: "end time",
  expiresAt: "expiry",
  durationMinutes: "length",
  listEstimateCents: "full price",
  expiresInHours: "number of hours",
};
/** The words Zod writes itself. Anything else in an issue was written in the schema, for people. */
const ZODS_OWN = /^(Too (big|small)\b|Invalid\b|Unrecognized\b|Required$)/;
/** Shown when the problem is not in something a person typed. */
const UNREADABLE =
  "Something here could not be read. Refresh the page and try again.";

/** "businessName" -> "business name"; null for a field no person fills in, such as an id. */
function fieldWords(path: readonly PropertyKey[]): string | null {
  const name = [...path].reverse().find(part => typeof part === "string");
  if (typeof name !== "string" || /ids?$/i.test(name)) return null;
  if (Object.hasOwn(FIELD_WORDS, name)) return FIELD_WORDS[name];
  if (!/^[a-z]+(?:[A-Z][a-z]*)*$/.test(name)) return null;
  return name
    .replace(/(Cents|Json)$/, "")
    .replace(/([A-Z])/g, " $1")
    .toLowerCase();
}

function sentence(issue: Issue): string {
  // for people already: "Choose a valid time zone."
  if (issue.message && !ZODS_OWN.test(issue.message)) return issue.message;
  const field = fieldWords(issue.path);
  if (!field) return UNREADABLE;
  const Field = field[0].toUpperCase() + field.slice(1);
  if (issue.code === "too_big" && issue.origin === "string")
    return `${Field} is too long. Use up to ${issue.maximum} characters.`;
  if (issue.code === "too_small" && issue.origin === "string")
    return Number(issue.minimum) > 1
      ? `${Field} is too short. Use at least ${issue.minimum} characters.`
      : `Fill in the ${field}.`;
  // a limit on a number is not repeated: amounts are kept in cents
  if (issue.code === "too_big")
    return issue.origin === "array"
      ? `${Field}: choose up to ${issue.maximum}.`
      : `${Field} is too high.`;
  if (issue.code === "too_small")
    return issue.origin === "array"
      ? `${Field}: choose at least ${issue.minimum}.`
      : `${Field} is too low.`;
  if (issue.code === "invalid_format" && issue.format === "email")
    return "Enter a valid email address.";
  if (
    issue.code === "invalid_type" &&
    /received undefined$/.test(issue.message)
  )
    return `Fill in the ${field}.`;
  return `Check the ${field} and try again.`;
}

/**
 * What is wrong with what was sent, as one plain sentence. Only the first problem is named, and never
 * the value, the pattern or the list of issues.
 */
export function validationMessage(error: ZodError): string {
  return error.issues[0] ? sentence(error.issues[0]) : UNREADABLE;
}
