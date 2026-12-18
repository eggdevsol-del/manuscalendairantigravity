/**
 * Emailed claim links for signed-out booking requests ("no password needed").
 *
 * A public request writes one lead_claim_links row holding a random nonce, and an outbox row naming
 * only the row's id. The link itself is `${id}.${MAC}`, where the MAC is an HMAC-SHA256 of the id and
 * nonce under the server's auth secret. So neither the database nor the outbox ever holds a usable
 * link, and an outbox retry rebuilds the same link from the same row.
 *
 * The link is a sign-in credential: it is never returned to the browser that sent the request, it
 * works once (auth.claimLeadByEmailLink marks it used under a row lock) and only for seven days.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, eq, gt, lt, lte, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import type { MySql2Database } from "drizzle-orm/mysql2";
import * as schema from "../../drizzle/schema";
import { getAuthSecret } from "../_core/auth-secret";
import { isDeadlock } from "./publicSlug";

type Database = MySql2Database<typeof schema>;

/** How long an emailed link works. */
export const CLAIM_LINK_DAYS = 7;
/** At most this many links go to one address in any 24 hours, whatever is submitted. */
export const CLAIM_LINKS_PER_DAY = 3;
/** The one answer for a link that is unreadable, forged, expired or already used. */
export const CLAIM_LINK_GONE =
  "This link has expired or was already used. Sign in, or ask for a new link.";
export const CLAIM_LINK_SUBJECT = "Follow your tattoo request";

const DAY_MS = 24 * 60 * 60 * 1000;

/** "2026-12-19 03:04:05", UTC, the way the other datetime columns are written. */
export const mysqlDateTime = (date: Date) =>
  date.toISOString().slice(0, 19).replace("T", " ");

/** A stored UTC datetime string read back as an instant. */
export const fromMysql = (value: string) =>
  new Date(`${value.replace(" ", "T").slice(0, 19)}Z`);

function mac(id: number, nonce: string): Buffer {
  return createHmac("sha256", getAuthSecret())
    .update(`lead-claim:${id}:${nonce}`)
    .digest();
}

/** The link's token for one row. The same row always gives the same token. */
export function claimToken(id: number, nonce: string): string {
  return `${id}.${mac(id, nonce).toString("base64url")}`;
}

/**
 * The row id a token names, or null when it cannot be one of ours. Says nothing about whether the
 * token is genuine: that needs the row's nonce (verifyClaimToken).
 */
export function claimTokenId(token: string): number | null {
  if (typeof token !== "string" || token.length > 300) return null;
  const match = /^([1-9][0-9]{0,9})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id <= 2147483647 ? id : null;
}

/** True only when the token is this row's own token, compared in constant time. */
export function verifyClaimToken(
  token: string,
  link: { id: number; nonce: string }
): boolean {
  if (claimTokenId(token) !== link.id) return false;
  const given = Buffer.from(token.slice(token.indexOf(".") + 1), "base64url");
  const expected = mac(link.id, link.nonce);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The token belongs to this row, the row is unused and it has not expired. */
export function claimLinkUsable(
  token: string,
  link: Pick<
    schema.SelectLeadClaimLink,
    "id" | "nonce" | "usedAt" | "expiresAt"
  >,
  now: Date
): boolean {
  if (!verifyClaimToken(token, link)) return false;
  if (link.usedAt) return false;
  return fromMysql(link.expiresAt).getTime() > now.getTime();
}

/** Where the emailed link opens. Throws without APP_URL so the outbox retries rather than mails a wrong host. */
export function claimLinkUrl(token: string): string {
  const base = (process.env.APP_URL || process.env.VITE_APP_URL || "").replace(
    /\/+$/,
    ""
  );
  if (!/^https?:\/\//.test(base))
    throw new Error("Claim links need APP_URL to be set.");
  return `${base}/claim?t=${encodeURIComponent(token)}`;
}

/** The email for one link row. Holds the link, so it is built only at send time and never stored. */
export function claimLinkEmail(
  link: Pick<
    schema.SelectLeadClaimLink,
    "id" | "nonce" | "email" | "expiresAt"
  >,
  options: { artistName?: string | null; expiresLabel: string }
): { to: string; subject: string; body: string } {
  const to = options.artistName?.trim()
    ? ` to ${options.artistName.trim()}`
    : "";
  return {
    to: link.email,
    subject: CLAIM_LINK_SUBJECT,
    body: [
      `Your tattoo request${to} is saved.`,
      "",
      "Open this link to follow it and read the reply. No password needed:",
      claimLinkUrl(claimToken(link.id, link.nonce)),
      "",
      `The link works once, until ${options.expiresLabel}.`,
      "",
      "If you didn't send a request, ignore this email.",
    ].join("\n"),
  };
}

/**
 * Locks every claim link to one address, in id order, and returns them. Every path that links a
 * signed-out request to an account for that address (the emailed link, claimLead) or writes a new
 * link for it (resendClaimLink) takes this first, then the lead, so they wait for each other in one
 * order. Taken as the transaction's first statement, it also means the plain reads after it (the
 * user by email) see whatever the transaction it waited for committed: InnoDB fixes a transaction's
 * snapshot at its first plain read, not at BEGIN.
 */
export async function lockClaimLinks(
  db: Pick<Database, "select">,
  email: string
) {
  return db
    .select()
    .from(schema.leadClaimLinks)
    .where(eq(schema.leadClaimLinks.email, email.trim().toLowerCase()))
    .orderBy(asc(schema.leadClaimLinks.id))
    .for("update");
}

/**
 * How many links to the same address were written in the 24 hours before this one, by row order.
 * The outbox asks this before it sends, so the 3-a-day cap holds even when several requests wrote
 * links at the same moment (each saw too few to stop at write time): every send of the same row
 * gets the same answer, and no lock is needed. A row that is never emailed is harmless, because
 * nobody holds its token.
 */
export async function claimLinksBefore(
  db: Pick<Database, "select">,
  link: Pick<schema.SelectLeadClaimLink, "id" | "email" | "createdAt">
): Promise<number> {
  const [earlier] = await db
    .select({ n: sql<number>`count(*)` })
    .from(schema.leadClaimLinks)
    .where(
      and(
        eq(schema.leadClaimLinks.email, link.email),
        lt(schema.leadClaimLinks.id, link.id),
        gt(
          schema.leadClaimLinks.createdAt,
          mysqlDateTime(new Date(fromMysql(link.createdAt).getTime() - DAY_MS))
        )
      )
    );
  return Number(earlier?.n ?? 0);
}

/** Said when a claim met another one for the same address twice in a row. */
export const CLAIM_BUSY =
  "Your request is being linked on another device. Wait a moment, then try again.";

/**
 * Runs a whole claim transaction, and once more if InnoDB chose it as a deadlock victim (two claims
 * for an address with no links yet can meet on the same index gap). A second deadlock is told
 * calmly instead of as the masked server error. Wrap the outermost transaction only.
 */
export async function retryClaimOnDeadlock<T>(
  work: () => Promise<T>
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isDeadlock(error)) throw error;
  }
  try {
    return await work();
  } catch (error) {
    if (isDeadlock(error))
      throw new TRPCError({ code: "CONFLICT", message: CLAIM_BUSY });
    throw error;
  }
}

/**
 * Writes a claim link and its outbox email for one lead, in the caller's transaction, unless this
 * address already had CLAIM_LINKS_PER_DAY links in the last 24 hours. The outbox payload names the
 * row only: the token is rebuilt when the email is sent.
 *
 * The count here is a plain read, so requests written at the same moment can all pass it; the
 * outbox makes the cap exact before it sends (claimLinksBefore). It is not a locking count on
 * purpose: two locking reads of an empty range both take the gap, then both inserts wait on the
 * other's gap lock, and InnoDB rolls back a whole public request.
 *
 * Returns the new row's id, or null when the cap held it back.
 */
export async function issueClaimLink(
  db: Pick<Database, "select" | "insert">,
  input: { leadId: number; email: string; now?: Date }
): Promise<number | null> {
  const now = input.now ?? new Date();
  const email = input.email.trim().toLowerCase();
  const [recent] = await db
    .select({ n: sql<number>`count(*)` })
    .from(schema.leadClaimLinks)
    .where(
      and(
        eq(schema.leadClaimLinks.email, email),
        gt(
          schema.leadClaimLinks.createdAt,
          mysqlDateTime(new Date(now.getTime() - DAY_MS))
        )
      )
    );
  if (Number(recent?.n ?? 0) >= CLAIM_LINKS_PER_DAY) return null;
  const [inserted] = await db.insert(schema.leadClaimLinks).values({
    leadId: input.leadId,
    email,
    nonce: randomBytes(32).toString("hex"),
    expiresAt: mysqlDateTime(
      new Date(now.getTime() + CLAIM_LINK_DAYS * DAY_MS)
    ),
    createdAt: mysqlDateTime(now),
  });
  const claimId = Number(inserted.insertId);
  await db.insert(schema.notificationOutbox).values({
    eventType: "lead_claim_link",
    status: "pending",
    payloadJson: JSON.stringify({ claimId }),
  });
  return claimId;
}

/**
 * Moves a signed-out request to its client: the lead, its conversation and its consultation.
 * Used by auth.claimLead (password or Google) and auth.claimLeadByEmailLink, inside their writes.
 */
export async function linkLeadToUser(
  db: Pick<Database, "update">,
  lead: {
    id: number;
    artistId?: string | null;
    conversationId?: number | null;
    consultationId?: number | null;
    createdAt?: string | null;
  },
  userId: string
): Promise<void> {
  await db
    .update(schema.leads)
    .set({ clientId: userId })
    .where(eq(schema.leads.id, lead.id));
  if (lead.conversationId)
    await db
      .update(schema.conversations)
      .set({ clientId: userId })
      .where(eq(schema.conversations.id, lead.conversationId));
  if (lead.consultationId)
    await db
      .update(schema.consultations)
      .set({ clientId: userId })
      .where(eq(schema.consultations.id, lead.consultationId));
  if (lead.conversationId && lead.artistId && lead.createdAt)
    await moveRequestMessagesToClient(
      db,
      {
        artistId: lead.artistId,
        conversationId: lead.conversationId,
        createdAt: lead.createdAt,
      },
      userId
    );
}

/**
 * The request summary and its photo grids are written with the artist's id, because the client has
 * no account when the form is sent. Once the request is claimed they become the client's own, so
 * they show on the client's side of the thread and a report on those photos names the client.
 *
 * Only the system rows of this one conversation that the artist's id wrote at submission are
 * touched: the summary carrying booking_request metadata, and the reference and placement grids.
 * submitPublicBooking writes the lead and these rows with one timestamp, so a row written after the
 * lead (anything the artist sends later, whatever its type or metadata) stays the artist's, and a
 * second claim moves nothing new. A summary from before the metadata existed has none, so it stays
 * with the artist (its grids still move). A lead without a creation time moves nothing.
 *
 * The artist was never added to these rows' readers (nobody reads their own rows), so the same
 * update marks them read for the artist, the way markMessagesAsRead does: old request rows do not
 * come back as unread the day the client follows the link.
 */
async function moveRequestMessagesToClient(
  db: Pick<Database, "update">,
  lead: { artistId: string; conversationId: number; createdAt: string },
  userId: string
): Promise<void> {
  const readers = sql`IF(JSON_VALID(${schema.messages.readBy}), ${schema.messages.readBy}, JSON_ARRAY())`;
  await db
    .update(schema.messages)
    .set({
      senderId: userId,
      readBy: sql`IF(JSON_CONTAINS(${readers}, JSON_QUOTE(${lead.artistId})), ${schema.messages.readBy}, JSON_ARRAY_APPEND(${readers}, '$', ${lead.artistId}))`,
    })
    .where(
      and(
        eq(schema.messages.conversationId, lead.conversationId),
        eq(schema.messages.senderId, lead.artistId),
        eq(schema.messages.messageType, "system"),
        lte(schema.messages.createdAt, lead.createdAt),
        sql`((JSON_VALID(${schema.messages.metadata}) AND JSON_UNQUOTE(JSON_EXTRACT(${schema.messages.metadata}, '$.type')) = 'booking_request') OR (JSON_VALID(${schema.messages.content}) AND JSON_UNQUOTE(JSON_EXTRACT(${schema.messages.content}, '$.type')) IN ('reference_grid', 'placement_grid')))`
      )
    );
}
