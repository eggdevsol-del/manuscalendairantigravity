import { TRPCError } from "@trpc/server";
import { REQUESTS_PAUSED } from "../../shared/publicOpenings";

export { REQUESTS_PAUSED };

/** The part of artistSettings that says whether the booking page takes requests. */
type RequestSwitch =
  | { funnelEnabled?: number | boolean | null }
  | null
  | undefined;

/**
 * True only while the artist's booking page is switched on (artistSettings.funnelEnabled = 1), the
 * same switch the live page reads for its Request button (feed.getPublicArtistProfile). No settings
 * row means no booking page, so it reads as paused.
 */
export function takingRequests(settings: RequestSwitch): boolean {
  return Number(settings?.funnelEnabled) === 1;
}

/**
 * Refuses a new request while the booking page is paused, with calm words the client can show
 * (CONFLICT, so the error formatter keeps the message). Call it before any write.
 */
export function assertTakingRequests(settings: RequestSwitch): void {
  if (!takingRequests(settings))
    throw new TRPCError({ code: "CONFLICT", message: REQUESTS_PAUSED });
}
