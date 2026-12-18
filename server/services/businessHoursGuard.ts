import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  OutsideHoursError,
  unconfirmedOutsideHours,
  type HoursSitting,
} from "../../shared/businessHours";
import {
  getBusinessTimezone,
  isValidTimezone,
} from "../../shared/utils/timezone";

/** Per-sitting confirmations from the artist; each key covers one exact start and end. */
export const confirmedOutsideHoursInput = z
  .array(z.string().max(64))
  .max(64)
  .optional();

/**
 * Refuses sittings outside the artist's business hours unless the artist confirmed each one. Only for
 * artist-initiated bookings and moves: clients accepting a proposed time, imports and jobs never call this.
 *
 * Hours are wall-clock times, read in the zone the sitting is booked in (the zone the booking screen and
 * the slot finder worked in), so the guard agrees with what the artist saw. The saved business zone is
 * the fallback when a booking carries no zone.
 */
export function requireHoursConfirmed(
  settings:
    | { workSchedule?: unknown; timeZone?: string | null }
    | null
    | undefined,
  sittings: HoursSitting[],
  confirmed?: readonly string[],
  bookedIn?: string | null
) {
  const issues = unconfirmedOutsideHours(
    settings?.workSchedule,
    bookedIn && isValidTimezone(bookedIn)
      ? bookedIn
      : getBusinessTimezone(settings?.timeZone || undefined),
    sittings,
    confirmed
  );
  if (!issues.length) return;
  const cause = new OutsideHoursError(issues);
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: cause.message,
    cause,
  });
}

/** The refusal a client sees when the time they asked for is outside the artist's hours. */
export const OUTSIDE_ARTIST_HOURS = "That time is outside your artist's hours";

/**
 * Refuses sittings outside the artist's business hours, for writes a client starts (asking to move a
 * sitting, taking a waitlist opening as a move, public openings and requests). Unlike
 * requireHoursConfirmed it takes no confirmations and no caller's zone: a client cannot agree to work
 * outside someone else's hours, and the hours are always read on the artist's saved clock. A schedule
 * that was never set up, or cannot be read, refuses nothing, as checkBusinessHours decides.
 */
export function requireWithinArtistHours(
  settings:
    | { workSchedule?: unknown; timeZone?: string | null }
    | null
    | undefined,
  sittings: HoursSitting[]
) {
  const issues = unconfirmedOutsideHours(
    settings?.workSchedule,
    getBusinessTimezone(settings?.timeZone || undefined),
    sittings
  );
  if (!issues.length) return;
  // no cause: the per-sitting detail is the confirmation flow's, which a client does not have
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: OUTSIDE_ARTIST_HOURS,
  });
}
