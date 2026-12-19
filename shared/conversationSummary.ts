/* The client card's AI summary of the conversation: what the client wants, the points they raised
   and what the thread is waiting on, written by the app's AI helper from the artist's own messages
   with this client (server/services/conversationSummary). It never carries money, dates, times or
   booking status: the At a glance facts own those. projects.clientConversationSummary and the
   practice preview both answer with this shape, or null. */

import { z } from "zod";

export interface ConversationSummary {
  /** One sentence: the tattoo they want. */
  idea: string;
  /** Up to four short points: preferences, concerns, health or comfort notes, agreed details. */
  points: string[];
  /** What the conversation is waiting on, in words, or null. */
  next: string | null;
  /** When it was written, as an ISO instant. */
  writtenAt: string;
}

export const SUMMARY_POINTS_MAX = 4;
const IDEA_MAX = 220;
const POINT_MAX = 160;

/** Money, payment or booking status, clock times, days or dates: the facts lines own those, so the
    AI's words never say them. Words that are also tattoo subjects ("sun", "quote", "balance") are
    only caught next to a number or a payment word. */
const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const FORBIDDEN = new RegExp(
  [
    "[$€£]\\s?\\d", // $300
    "\\b\\d+(?:[.,]\\d+)?\\s?(?:dollars?|bucks|aud|k)\\b", // 300 dollars, 300 AUD, 2k
    "\\baud\\s?\\d", // AUD300
    "\\b(?:price|cost|quote|deposit|charge|fee|rate|balance)s?\\s*(?:of|at|is|was|for)?\\s*\\d", // quote of 300
    // payment and booking status
    "\\b(?:paid|unpaid|pay(?:s|ing|ments?)?|deposits?|refund(?:s|ed)?|invoice[ds]?|owing|owed|booked|booking|confirmed|cancel+ed|cancel+ation|resched\\w*|quoted|price[ds]?|pricing|costs?|fees?)\\b",
    "\\b(?:in full|all up|per hour|hourly rate)\\b",
    // clock times
    "\\b\\d{1,2}(?::\\d{2})?\\s?(?:am|pm)\\b", // 10am, 2:30 pm
    "\\b\\d{1,2}:\\d{2}\\b", // 14:30
    // days and dates
    "\\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|weds?|thu(?:rs?)?|fri)\\b",
    "\\b(?:today|tonight|tomorrow|yesterday|arvo|fortnight|weekend|(?:next|this|last) (?:week|month|year))\\b",
    "\\b\\d{1,2}(?:st|nd|rd|th)\\b", // the 14th
    `\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b`, // 3rd of March
    `\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, // March 3
    "\\b\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?\\b", // 3/4
  ].join("|"),
  "i"
);

/** True when a line says an amount, a payment or booking status, a clock time, a day or a date. */
export function saysMoneyOrDate(text: string): boolean {
  return FORBIDDEN.test(text);
}

/** An idea that only says the messages do not describe a tattoo yet. */
const NOT_CLEAR = /^not clear(?: from the messages)?(?: yet)?\.?$/i;

const line = (max: number) =>
  z
    .string()
    .transform(s => s.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(2).max(max));

const shape = z
  .object({
    // null when the messages do not say what tattoo they want yet
    idea: z.union([line(IDEA_MAX), z.null()]),
    points: z.array(line(POINT_MAX)).max(SUMMARY_POINTS_MAX),
    next: z
      .union([line(POINT_MAX), z.literal(""), z.null()])
      .optional()
      .transform(v => (v ? v : null)),
  })
  .strict();

/**
 * The AI's answer as a summary, or null when it is not exactly the agreed JSON: not JSON, a missing
 * or empty idea, more than four points, a line too long, an unknown key. An idea of null (or the old
 * "Not clear from the messages yet") is no summary, so the strip keeps the client's own first words.
 * An idea that says money, status or a date is refused; a point or "next" that does is dropped, so
 * the strip never contradicts the facts.
 */
export function parseConversationSummary(
  raw: unknown,
  writtenAt: string
): ConversationSummary | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const parsed = shape.safeParse(value);
  if (!parsed.success) return null;
  const { idea, points, next } = parsed.data;
  if (!idea || NOT_CLEAR.test(idea) || saysMoneyOrDate(idea)) return null;
  return {
    idea,
    points: points.filter(p => !saysMoneyOrDate(p)),
    next: next && !saysMoneyOrDate(next) ? next : null,
    writtenAt,
  };
}
