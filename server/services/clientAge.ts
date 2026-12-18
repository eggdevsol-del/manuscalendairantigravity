import { TRPCError } from "@trpc/server";
import {
  calendarDateInTimeZone,
  isAdult,
  parseDateOfBirth,
  UNDERAGE_MESSAGE,
} from "../../shared/age";

export const ADD_DATE_OF_BIRTH = "Add your date of birth to send a request.";

/** A stored users.birthday ("YYYY-MM-DD HH:MM:SS" or "YYYY-MM-DD") as a real calendar date, else null. */
export function storedDateOfBirth(
  stored: string | null | undefined
): string | null {
  const day = typeof stored === "string" ? stored.slice(0, 10) : "";
  return parseDateOfBirth(day) ? day : null;
}

/**
 * The 18+ rule for a signed-in person sending a request. The birthday already on the account wins;
 * only without one is the typed date read. "Today" is the date at the artist's studio (their
 * artistSettings.timeZone), as on the public form, so an 18th birthday starts when it does there.
 *
 * Returns the date of birth as YYYY-MM-DD, so the caller can keep a typed one on an account that had
 * none. Refusals are BAD_REQUEST with words the person can act on.
 */
export function requireAdult({
  storedBirthday,
  typed,
  timeZone,
  now = new Date(),
}: {
  storedBirthday: string | null | undefined;
  typed: string | null | undefined;
  timeZone: string | null | undefined;
  now?: Date;
}): string {
  const typedDay = typeof typed === "string" ? typed.trim() : "";
  const dob =
    storedDateOfBirth(storedBirthday) ??
    (parseDateOfBirth(typedDay) ? typedDay : null);
  if (!dob)
    throw new TRPCError({ code: "BAD_REQUEST", message: ADD_DATE_OF_BIRTH });
  if (!isAdult(dob, calendarDateInTimeZone(timeZone, now)))
    throw new TRPCError({ code: "BAD_REQUEST", message: UNDERAGE_MESSAGE });
  return dob;
}
