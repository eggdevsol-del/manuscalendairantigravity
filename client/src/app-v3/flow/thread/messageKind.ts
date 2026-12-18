import { mediaUrls, objectFromJson } from "../../data/messagePresentation";
import {
  readRequestSummary,
  requestSummaryFromMetadata,
  type RequestSummary,
  type Side,
} from "./threadData";

export type MessageKind =
  /** A move request; `initiator` is "client" when the client asked (the artist proposed otherwise). */
  | { kind: "reschedule"; requestId: number; initiator?: "client" }
  | { kind: "plan"; planId: number }
  | { kind: "promo"; offerId: number }
  | { kind: "invite" }
  | { kind: "legacy" }
  | { kind: "payreq"; bookingId: number }
  | { kind: "resdeposit" }
  /** forms.remind's line: the client also gets the way to that sitting's forms. */
  | { kind: "forms"; appointmentId: number }
  | {
      kind: "grid";
      urls: string[];
      label: string;
      /** Sent with a booking request: the server writes these as system messages from the artist,
       * but the photos are the client's. */
      fromRequest: boolean;
    }
  /** A photo someone sent; `caption` is the words they sent with it, when there are any. */
  | { kind: "photo"; url: string; caption?: string }
  | { kind: "pill" }
  | { kind: "request"; summary: RequestSummary }
  | { kind: "text" };

export interface KindInput {
  messageType: string;
  content: string;
  metadata: string | null;
  senderId?: string | null;
}

export interface KindOptions {
  /**
   * The conversation's client. A signed-in request is the client's own text message carrying
   * booking_request metadata; it is read as the request card only when the client sent it, because
   * the artist's messages may carry metadata of their own. Left out, such a message stays words.
   */
  clientId?: string | null;
}

/** The longest caption shown under a photo, as the server keeps it. */
export const PHOTO_CAPTION_MAX = 300;

/**
 * What a message is, in the order the thread has always read them: cards first (by metadata, which
 * only the server writes for these), then photos, then system lines, then words.
 */
export function kindOf(m: KindInput, options: KindOptions = {}): MessageKind {
  const meta = objectFromJson(m.metadata);
  if (meta.type === "reschedule_request")
    return meta.initiator === "client"
      ? {
          kind: "reschedule",
          requestId: Number(meta.requestId),
          initiator: "client",
        }
      : { kind: "reschedule", requestId: Number(meta.requestId) };
  if (meta.type === "session_plan" || m.messageType === "session_plan")
    return { kind: "plan", planId: Number(meta.sessionPlanId) };
  if (meta.type === "promotion_interest")
    return { kind: "promo", offerId: Number(meta.offerId) };
  if (m.messageType === "studio_invite") return { kind: "invite" };
  if (meta.type === "project_proposal") return { kind: "legacy" };
  if (meta.type === "payment_request")
    return {
      kind: "payreq",
      bookingId: Number(meta.bookingId || meta.appointmentId) || 0,
    };
  if (meta.type === "reschedule_deposit") return { kind: "resdeposit" };
  if (meta.type === "forms_reminder")
    return { kind: "forms", appointmentId: Number(meta.appointmentId) || 0 };
  const grid = objectFromJson(m.content);
  const urls = mediaUrls(grid);
  if (urls.length)
    return {
      kind: "grid",
      urls,
      label:
        grid.type === "placement_grid"
          ? "Placement photos"
          : grid.type === "reference_grid"
            ? "Reference photos"
            : typeof grid.label === "string" && grid.label.trim()
              ? grid.label.trim()
              : "Photos",
      fromRequest: m.messageType === "system",
    };
  if (m.messageType === "image" && /^https?:\/\//i.test(m.content)) {
    const caption =
      meta.type === "photo" && typeof meta.caption === "string"
        ? meta.caption.trim().slice(0, PHOTO_CAPTION_MAX)
        : "";
    return caption
      ? { kind: "photo", url: m.content, caption }
      : { kind: "photo", url: m.content };
  }
  if (
    m.messageType === "balance_paid" ||
    m.messageType === "session_plan_accepted"
  )
    return { kind: "pill" };
  if (m.messageType === "system") {
    // the server's metadata first; a request from before it was written is read from its words
    const summary =
      requestSummaryFromMetadata(meta, m.content) ??
      readRequestSummary(m.content);
    return summary ? { kind: "request", summary } : { kind: "pill" };
  }
  if (
    m.messageType === "text" &&
    meta.type === "booking_request" &&
    !!options.clientId &&
    m.senderId === options.clientId
  ) {
    const summary = requestSummaryFromMetadata(meta, m.content);
    if (summary) return { kind: "request", summary };
  }
  return { kind: "text" };
}

/**
 * The waitlist lines the server writes that have cards of their own (Cards.tsx): an offered time or
 * a last-minute slot (WaitlistOfferCard), and a sitting moved into an offered time (MovedLine). Null
 * for every other message, and for anything a person wrote. kindOf still reads these lines as pills
 * until the thread renders the cards, so no line ever falls through to a bare bubble.
 */
export type OfferLineKind =
  | { kind: "waitoffer"; entryId: number; slot: boolean }
  | { kind: "moved"; appointmentId: number };

export function offerLineKind(m: KindInput): OfferLineKind | null {
  if (m.messageType !== "system") return null;
  const meta = objectFromJson(m.metadata);
  if (meta.type === "waitlist_offer")
    return {
      kind: "waitoffer",
      entryId: Number(meta.entryId) || 0,
      slot: meta.source === "slot_offer",
    };
  if (meta.type === "waitlist_moved")
    return { kind: "moved", appointmentId: Number(meta.appointmentId) || 0 };
  return null;
}

/**
 * Words and photos a person wrote themselves, as opposed to booking and payment cards. Only these
 * can be reported one by one, and only these are folded away after a block. Photos sent with a
 * booking request are part of the request, which the server writes, so they are not.
 */
export function isWritten(k: MessageKind): boolean {
  return (
    k.kind === "text" ||
    k.kind === "photo" ||
    (k.kind === "grid" && !k.fromRequest)
  );
}

/**
 * Whether a message is the reader's own. The server writes a booking request (its summary and its
 * photo sets) as system messages from the artist, but they carry the client's words and photos.
 */
export function isOwnMessage(
  k: MessageKind,
  senderId: string | null | undefined,
  meId: string | null | undefined,
  side: Side
): boolean {
  if (k.kind === "request" || (k.kind === "grid" && k.fromRequest))
    return side === "client";
  return !!meId && senderId === meId;
}
