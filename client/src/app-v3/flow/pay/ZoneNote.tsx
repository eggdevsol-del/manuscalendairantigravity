import { zoneNote } from "@/features/workspace/bookingPresentation";
import { cx } from "../cx";

/**
 * "Times are in Sydney time", under times on the artist's clock, for someone whose own device is in
 * another zone. Nothing for everyone else: their clock already says the same.
 */
export function ZoneNote({
  timeZone,
  className,
}: {
  timeZone?: string | null;
  className?: string;
}) {
  const note = zoneNote(timeZone);
  return note ? <p className={cx("tf-cap", className)}>{note}.</p> : null;
}
