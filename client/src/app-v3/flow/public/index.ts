/**
 * Tattoi Flow: the public side an artist shares (/:slug, /book/:slug, /start/:slug).
 *
 *   ArtistPage     the artist's page: hero, who they are, good to know, how it works, work, services
 *   WorkViewer     their work one piece at a time, with "I want something like this"
 *   RequestSheet   the one-screen request and its Sent state (ClaimAccount for a signed-out sender)
 *   request        the draft, the checks and the exact procedure inputs (pure)
 *
 * Styles are in ./public.css (prefix pa-, under .tf-root), loaded by ArtistPage.
 */
export {
  ArtistPage,
  bookingFeeText,
  type ArtistContact,
  type PublicArtistProfile,
  type PublicViewer,
} from "./ArtistPage";
export { WorkViewer, type WorkItem } from "./WorkViewer";
export {
  RequestSheet,
  type RequestArtist,
  type RequestPrefill,
} from "./RequestSheet";
export { RequestSent, requestSteps, type SentRequest } from "./RequestSent";
export { ClaimAccount } from "./ClaimAccount";
export * as request from "./request";
