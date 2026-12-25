/**
 * An artist's cancellation policy: their own words, or the standard line when they have written none.
 * It is plain text everywhere. The consumer law line is not part of it: every screen that shows a
 * policy draws that line itself, so an artist can neither edit it nor remove it.
 */
export const DEFAULT_CANCELLATION_POLICY = "Deposits are non-refundable.";
export const CONSUMER_RIGHTS_LINE =
  "Your rights under consumer law still apply.";
/** The most an artist can write. */
export const CANCELLATION_POLICY_MAX = 1500;
/** The most a client may send back as the policy they were shown: older saved ones had no limit. */
export const POLICY_SHOWN_MAX = 65535;
export const POLICY_CHANGED_MESSAGE =
  "The cancellation policy has just changed. Read it again before you pay. Nothing was charged.";

export interface CancellationPolicy {
  text: string;
  /** True when these are the artist's own words, not the standard line. */
  custom: boolean;
}

/**
 * Policy words as they are kept and shown: plain lines, without control characters or the marks that
 * reorder or hide text.
 */
export function cleanPolicyText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(/[^\P{Cc}\n]/gu, "")
    .replace(/[\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, "")
    .replace(/[ \u00A0]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The policy a client reads, from the artist's saved row. Turned off, blank or missing: the default. */
export function cancellationPolicyOf(
  row:
    | { content?: string | null; enabled?: number | boolean | null }
    | null
    | undefined
): CancellationPolicy {
  const text =
    row && Number(row.enabled ?? 1) !== 0
      ? cleanPolicyText(row.content ?? "")
      : "";
  return text && text !== DEFAULT_CANCELLATION_POLICY
    ? { text, custom: true }
    : { text: DEFAULT_CANCELLATION_POLICY, custom: false };
}
