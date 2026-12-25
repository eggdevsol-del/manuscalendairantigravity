import type { ThreadOffer } from "../../components/ConversationOffer";
import type { QuoteRequest, RhythmChoice } from "./quotePlan";

/** Where the quote goes and what it starts from. Every field is optional. */
export interface QuoteParams {
  /** The client's conversation. A quote is always sent into one. */
  conversationId?: number | null;
  /** A booking request: its words and photos are shown, and it is marked quoted once the quote is sent. */
  leadId?: number | null;
  /** A signed-in client's request, which has no lead: it is marked answered once the quote is sent. */
  consultationId?: number | null;
  /** The request being answered, when it is already read: it picks the starting service. */
  request?: QuoteRequest | null;
  /** A client to quote when there is no conversation yet: one is opened when the quote is sent. */
  clientId?: string | null;
  /** A day to look in first, "yyyy-MM-dd" on the artist's clock. */
  day?: string | null;
  /** A start to use if it is free, epoch milliseconds. */
  start?: number | null;
  /** An offer the client is booking with: its dates and price rules apply. */
  offer?: ThreadOffer | null;
  /**
   * The quote still waiting for its deposit that this one replaces in one step (sessionPlans.create
   * replacesPlanId), when the artist chose to update it. Unset: nothing is replaced, and a quote
   * already waiting keeps its own dates.
   */
  replacesPlanId?: number | null;
}

/** The choices of a quote that was put back by Undo or refused by the server, to open it again as it was. */
export interface QuoteDraft {
  conversationId: number | null;
  leadId: number | null;
  /** A signed-in client's request picked for this quote; it has no lead. */
  consultationId?: number | null;
  clientId: string | null;
  serviceIndex: number;
  count: number;
  first: number | null;
  manual: boolean;
  rhythm: RhythmChoice;
  priceCents: number;
  depositPct: number | null;
  /** Sittings after the first moved to a time of their own, by position. */
  overrides: Record<number, number>;
}

export interface QuoteOpen extends QuoteParams {
  draft?: QuoteDraft;
  /** Shown at the top: why the quote came back. */
  notice?: string;
  /**
   * Times the server refused as taken. The artist's calendar cannot show why (a pending booking or
   * a held reschedule), so they are kept out of the suggestions as if booked.
   */
  refused?: { start: number; end: number }[];
}

let current: QuoteOpen | null = null;
let serial = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());

/**
 * Opens the Quote sheet. A QuoteSheetHost must be mounted (once is enough; more do no harm).
 * Times are judged on the artist's working hours, so `day` and `start` are only where to look first.
 */
export function openQuote(params: QuoteOpen = {}): void {
  current = { ...params };
  serial++;
  emit();
}

/** Closes the Quote sheet, if it is open. */
export function closeQuote(): void {
  if (!current) return;
  current = null;
  emit();
}

export const quoteStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  get: (): QuoteOpen | null => current,
  /** Changes on every open, so a second open of the same params starts afresh. */
  serial: () => serial,
};
