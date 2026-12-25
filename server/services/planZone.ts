import {
  getBusinessTimezone,
  isValidTimezone,
} from "../../shared/utils/timezone";

/**
 * The zone a plan's times are read on: the one saved with its proposal message, else the artist's own.
 * An older offer was accepted without saving a zone, so a missing or unreadable one is never read as
 * Brisbane or UTC while the artist has theirs saved.
 */
export function planZone(
  metadata: string | null | undefined,
  artistZone: string | null | undefined
): string {
  try {
    const zone = JSON.parse(metadata || "{}")?.scheduling?.timeZone;
    if (typeof zone === "string" && zone && isValidTimezone(zone)) return zone;
  } catch {
    /* unreadable metadata names no zone */
  }
  return getBusinessTimezone(artistZone);
}

/**
 * A proposal message with its zone filled in when none was saved, for the screens that draw the
 * plan's dates from it. Nothing is written; a message that has a zone comes back as it is.
 */
export function withPlanZone<T extends { metadata: string | null }>(
  message: T,
  artistZone: string | null | undefined
): T {
  let meta: any;
  try {
    meta = JSON.parse(message.metadata || "{}");
  } catch {
    return message;
  }
  if (!meta || typeof meta !== "object" || meta.scheduling?.timeZone)
    return message;
  return {
    ...message,
    metadata: JSON.stringify({
      ...meta,
      scheduling: {
        ...meta.scheduling,
        timeZone: getBusinessTimezone(artistZone),
      },
    }),
  };
}
