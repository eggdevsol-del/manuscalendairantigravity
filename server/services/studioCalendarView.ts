/**
 * A studio calendar as one member sees it (kept apart from appointmentService, with no imports, so a
 * router can call it whatever its tests mock). Owners and managers see every artist's open payment link;
 * a plain member sees only their own, because whether a client opened another artist's link, and how
 * often it was sent, is that artist's business. The same goes for a waiting move request (pendingMove).
 * Every other field is as the studio calendar has it.
 */
export function studioCalendarFor<
  T extends {
    artistId: string;
    pendingRequest: unknown;
    pendingMove?: unknown;
  },
>(rows: T[], viewerId: string, role: string | null | undefined): T[] {
  if (role === "owner" || role === "manager") return rows;
  return rows.map(row =>
    row.artistId === viewerId || (!row.pendingRequest && !row.pendingMove)
      ? row
      : {
          ...row,
          pendingRequest: null,
          ...(row.pendingMove === undefined ? {} : { pendingMove: null }),
        }
  );
}
