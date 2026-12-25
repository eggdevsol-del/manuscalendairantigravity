import { localToUTC } from "@shared/utils/timezone";

/** The latest date a date and time field takes, so its year part stays at four digits. */
export const LATEST_TYPED = "9999-12-31T23:59";

/** What a screen says when typedInstant cannot read what was typed. */
export const UNREADABLE_TIME =
  "That date can’t be read. Check the day, and use four digits for the year.";

/**
 * The instant of a date and time field, read on the artist's clock, or null when it is not a real time.
 * Some browsers let a fifth digit into the year, which localToUTC cannot read and throws on.
 */
export function typedInstant(value: string, zone: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  try {
    return localToUTC(value, zone);
  } catch {
    return null;
  }
}
