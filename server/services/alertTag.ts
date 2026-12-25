/** What an alert is about, the most particular first. */
const ABOUT = [
  "appointmentId",
  "bookingId",
  "sessionPlanId",
  "consultationId",
  "leadId",
  "entryId",
  "offerId",
  "ledgerId",
  "orderId",
  "conversationId",
] as const;

export interface TaggedAlert {
  title: string;
  body: string;
  url?: string;
  data?: Record<string, unknown>;
  /** The outbox row, say: the same on a retry, never shared by two alerts. */
  dedupeKey?: string;
}

/**
 * The label a browser files an alert under. An alert with the same label takes the place of the one
 * before it, so the label is the kind of alert and the sitting, conversation or other thing it is
 * about: a second message in a chat replaces the first, and never a booking request. An alert that
 * does not say what it is about gets a label of its own and replaces nothing.
 */
export function alertTag(alert: TaggedAlert): string {
  const data = alert.data ?? {};
  if (typeof data.tag === "string" && data.tag) return data.tag.slice(0, 200);
  // a chat message has no type: its title is who wrote it
  const kind =
    typeof data.type === "string" && data.type ? data.type : alert.title;
  const field = ABOUT.find(
    name => typeof data[name] === "number" || typeof data[name] === "string"
  );
  const page = alert.url ?? "";
  const about = field
    ? `${field}-${data[field]}`
    : /\/[^/?#]*\d/.test(page)
      ? page
      : (alert.dedupeKey ?? `${page} ${alert.body}`);
  return `${kind}:${about}`.slice(0, 200);
}
