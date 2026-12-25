/**
 * How a client was really told about a payment link, and the words an artist reads after sending one.
 * Only a way that was used is ever named: a card in the conversation the client can open, an email that
 * was queued, an alert to a browser they turned alerts on in.
 */
export interface PaymentLinkReach {
  conversation: boolean;
  email: boolean;
  alert: boolean;
}

/** The reach a send answered with; undefined from an older server, or when nothing new was sent. */
export function reachOf(result: unknown): PaymentLinkReach | undefined {
  const reach = (result as { reached?: Partial<PaymentLinkReach> } | null)
    ?.reached;
  return reach && typeof reach === "object"
    ? {
        conversation: !!reach.conversation,
        email: !!reach.email,
        alert: !!reach.alert,
      }
    : undefined;
}

/** "in your conversation, by email and as an alert"; empty when the client was not told at all. */
export function reachWays(reach: PaymentLinkReach): string {
  const ways = [
    reach.conversation ? "in your conversation" : "",
    reach.email ? "by email" : "",
    reach.alert ? "as an alert" : "",
  ].filter(Boolean);
  return ways.length > 1
    ? `${ways.slice(0, -1).join(", ")} and ${ways[ways.length - 1]}`
    : (ways[0] ?? "");
}

const NOT_TOLD = (first: string) =>
  `${first} was not told. Contact them yourself`;

/** After a payment link is sent, or sent again. */
export function linkSentWords(
  first: string,
  reach: PaymentLinkReach | undefined,
  again = false
): string {
  const link = again ? "Fresh link" : "Payment link";
  if (!reach) return `${link} made for ${first}`;
  const ways = reachWays(reach);
  return ways
    ? `${link} sent to ${first} ${ways}`
    : `${link} made, but ${NOT_TOLD(first)}`;
}

/** After an amount is asked for: "A$620.40 requested from Sam in your conversation". */
export function requestedWords(
  amount: string,
  first: string,
  reach: PaymentLinkReach | undefined
): string {
  if (!reach) return `${amount} requested from ${first}`;
  const ways = reachWays(reach);
  return ways
    ? `${amount} requested from ${first} ${ways}`
    : `Link made for ${amount}, but ${NOT_TOLD(first)}`;
}
