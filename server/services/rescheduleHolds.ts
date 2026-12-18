import { firstBusyConflict } from "./busyTime";

/**
 * True when a pending, unexpired reschedule request holds any of [start, end). The hold source of
 * busyTime, on the caller's connection (inside a transaction it reads under that transaction's locks).
 * The appointment being moved is not held up by its own request.
 */
export async function hasRescheduleHold(
  db: any,
  artistId: string,
  start: Date,
  end: Date,
  excludeAppointmentId?: number
) {
  return !!(await firstBusyConflict(db, artistId, start, end, {
    kinds: ["hold"],
    excludeAppointmentId,
  }));
}
