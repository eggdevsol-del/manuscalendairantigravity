import type { InboxRequest } from "./hooks/useInboxRequests";

/** A request with the names a lead has (funnel.getLeads), whichever of the two lists it came from. */
export type RequestRow = Record<string, unknown> & {
  id: number;
  /** Set for a signed-in client's request, which lives in their conversation and has no lead. */
  consultationId?: number | null;
  conversationId?: number | null;
};

const WORDS = "\nDescription:\n";

/**
 * One inbox request as Home and the Quote sheet read it. A lead is given as it is. A signed-in client's
 * request is stored as plain lines ("Size: …", then "Description:" and their words, as
 * consultations.create writes it), so its details are read back into the lead's names.
 */
export function requestRow(item: InboxRequest): RequestRow {
  if (item.type === "lead")
    return { ...item.data, id: item.id, consultationId: null };
  const text = String(item.description ?? "");
  const at = text.indexOf(WORDS);
  const facts: Record<string, string> = {};
  if (at >= 0)
    for (const line of text.slice(0, at).split("\n")) {
      const fact = /^(Style|Placement|Size|Timeframe): (.+)$/.exec(line.trim());
      if (fact) facts[fact[1]] = fact[2].trim();
    }
  return {
    id: item.id,
    consultationId: item.id,
    conversationId: item.data?.conversationId ?? null,
    status: "new",
    clientId: item.data?.clientId ?? null,
    clientName: item.name,
    createdAt: item.date,
    estimatedSize: facts.Size ?? null,
    preferredTimeframe: facts.Timeframe ?? null,
    placement: facts.Placement ?? null,
    stylePreferences: facts.Style
      ? facts.Style.split(",")
          .map(style => style.trim())
          .filter(Boolean)
      : [],
    // their photos are messages in the conversation, not part of the request
    referenceImages: [],
    projectDescription: (at >= 0 ? text.slice(at + WORDS.length) : text).trim(),
  };
}
