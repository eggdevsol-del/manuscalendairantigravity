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
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  sql,
  type SQL,
} from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import type { MySql2Database } from "drizzle-orm/mysql2";
import * as schema from "../../drizzle/schema";
import { getAuthSecret } from "../_core/auth-secret";
import { emailAvailable } from "./email";
import { isDeadlock } from "./publicSlug";

type Database = MySql2Database<typeof schema>;

/** How long an emailed link works. */
export const CLAIM_LINK_DAYS = 7;
/** At most this many links from the public form go to one address in any 24 hours, whatever is submitted. */
export const CLAIM_LINKS_PER_DAY = 3;
/**
 * An artist's answers have their own limits, so requests sent to three artists in a day never use up the
 * emails that say one of them replied: one reply email and one quote email per request in 24 hours, and
 * at most this many answers to one address, whoever sends them.
 */
export const ANSWER_LINKS_PER_DAY = 6;
/**
 * Reminders about a quote and notices that one lapsed count apart from answers, so chasing one quote never
 * uses up the email that carries another: at most this many of them to one address in 24 hours.
 */
export const QUOTE_NOTICES_PER_DAY = 3;
/** One reminder email per request in this long, the same wait as the artist's "Remind now". */
export const REMINDER_GAP_HOURS = 12;
/** A reply this soon after a quote email sends no email of its own: that link opens the same place. */
export const REPLY_AFTER_QUOTE_HOURS = 6;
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

/**
 * Why a link was sent again before the client opened the first one: the artist answered, or their quote
 * is waiting for its deposit or has lapsed.
 */
export type ClaimLinkReason = "reply" | "quote" | "reminder" | "lapsed";

/**
 * The first letter of such a link's nonce says what it was sent for. The rest is random hex, as all
 * of a public form link's nonce is, and hex has none of these letters: so the row itself says which limit it
 * counts against, both when it is written and when the outbox sends it.
 */
const REASON_MARK: Record<ClaimLinkReason, string> = {
  reply: "r",
  quote: "q",
  reminder: "m",
  lapsed: "l",
};
const REASONS = Object.keys(REASON_MARK) as ClaimLinkReason[];

/** What a link was sent for; null for a link from the public form. */
export const linkReason = (
  nonce: string | null | undefined
): ClaimLinkReason | null =>
  REASONS.find(reason => nonce?.startsWith(REASON_MARK[reason])) ?? null;

/** True for the artist's own words or quote; false for a notice about a quote already sent. */
const isAnswer = (reason: ClaimLinkReason) =>
  reason === "reply" || reason === "quote";

/** The words of each email: its subject, what happened, and what the link is for. */
const REASON_WORDS: Record<
  ClaimLinkReason,
  (name: string | undefined) => [subject: string, line: string, to: string]
> = {
  reply: (name = "Your artist") => [
    `${name} replied to your tattoo request`,
    `${name} has replied to your tattoo request.`,
    "read the reply and answer",
  ],
  quote: (name = "Your artist") => [
    `${name} sent you a quote`,
    `${name} has sent you a quote with dates and a price.`,
    "see it",
  ],
  reminder: (name = "your artist") => [
    `Your quote from ${name} is waiting`,
    `Your quote from ${name} is waiting for its deposit. Pay it to book the dates.`,
    "see the quote",
  ],
  lapsed: (name = "your artist") => [
    `Your quote from ${name} has lapsed`,
    `The deposit for your quote from ${name} was not paid in time, so its dates are free again.`,
    "message your artist if you still want them",
  ],
};

/** The email for one link row. Holds the link, so it is built only at send time and never stored. */
export function claimLinkEmail(
  link: Pick<
    schema.SelectLeadClaimLink,
    "id" | "nonce" | "email" | "expiresAt"
  >,
  options: {
    artistName?: string | null;
    expiresLabel: string;
    /** What the email is about, when it is not the public form's own (the outbox payload's reason). */
    reason?: ClaimLinkReason | null;
  }
): { to: string; subject: string; body: string } {
  if (options.reason && REASONS.includes(options.reason)) {
    // one line of plain text: a name never adds a line to the subject
    const [subject, line, purpose] = REASON_WORDS[options.reason](
      options.artistName?.replace(/\s+/g, " ").trim() || undefined
    );
    return {
      to: link.email,
      subject,
      body: [
        line,
        "",
        `Open this link to ${purpose}. No password needed:`,
        claimLinkUrl(claimToken(link.id, link.nonce)),
        "",
        `The link works once, until ${options.expiresLabel}.`,
        "",
        "If you didn't send a request, ignore this email.",
      ].join("\n"),
    };
  }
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

/** Links from the public form among the rows a condition finds. Below the cap answers may be counted in. */
async function publicLinks(
  db: Pick<Database, "select">,
  where: SQL | undefined
): Promise<number> {
  const [all] = await db
    .select({ n: sql<number>`count(*)` })
    .from(schema.leadClaimLinks)
    .where(where);
  const total = Number(all?.n ?? 0);
  if (total < CLAIM_LINKS_PER_DAY) return total;
  const rows = await db
    .select({ nonce: schema.leadClaimLinks.nonce })
    .from(schema.leadClaimLinks)
    .where(where);
  return total - rows.filter(row => linkReason(row.nonce)).length;
}

/** Links to the same address written in the 24 hours before this one, by row order. */
const linksBefore = (
  link: Pick<schema.SelectLeadClaimLink, "id" | "email" | "createdAt">
) =>
  and(
    eq(schema.leadClaimLinks.email, link.email),
    lt(schema.leadClaimLinks.id, link.id),
    gt(
      schema.leadClaimLinks.createdAt,
      mysqlDateTime(new Date(fromMysql(link.createdAt).getTime() - DAY_MS))
    )
  );

/**
 * Whether a link is within the limits it was written under. The outbox asks this before it sends, so
 * the limits hold even when several requests wrote links at the same moment (each saw too few to stop
 * at write time): every send of the same row gets the same answer, and no lock is needed. A row that is
 * never emailed is harmless, because nobody holds its token.
 */
export async function claimLinkAllowed(
  db: Pick<Database, "select">,
  link: Pick<
    schema.SelectLeadClaimLink,
    "id" | "email" | "createdAt" | "leadId" | "nonce"
  >
): Promise<boolean> {
  const reason = linkReason(link.nonce);
  if (!reason)
    return (await publicLinks(db, linksBefore(link))) < CLAIM_LINKS_PER_DAY;
  const earlier = await answersIn(db, linksBefore(link));
  const at = fromMysql(link.createdAt);
  return answerLimit(earlier, link.leadId, reason, at) === null;
}

type SentAnswer = {
  leadId: number;
  createdAt: string;
  reason: ClaimLinkReason;
};

/** The links with a reason (not the public form's) among the rows a condition finds. */
async function answersIn(
  db: Pick<Database, "select">,
  where: SQL | undefined
): Promise<SentAnswer[]> {
  const rows = await db
    .select({
      leadId: schema.leadClaimLinks.leadId,
      nonce: schema.leadClaimLinks.nonce,
      createdAt: schema.leadClaimLinks.createdAt,
    })
    .from(schema.leadClaimLinks)
    .where(where);
  return rows.flatMap(row => {
    const reason = linkReason(row.nonce);
    return reason
      ? [{ leadId: row.leadId, createdAt: row.createdAt, reason }]
      : [];
  });
}

/** What stops one more email at `at`, given the address's links with a reason in the 24 hours before it. */
function answerLimit(
  earlier: SentAnswer[],
  leadId: number,
  reason: ClaimLinkReason,
  at: Date
): "already" | "limit" | null {
  const since =
    reason === "reminder" ? +at - REMINDER_GAP_HOURS * 3_600_000 : -Infinity;
  if (
    earlier.some(
      a =>
        a.leadId === leadId &&
        a.reason === reason &&
        +fromMysql(a.createdAt) > since
    )
  )
    return "already";
  const answer = isAnswer(reason);
  const cap = answer ? ANSWER_LINKS_PER_DAY : QUOTE_NOTICES_PER_DAY;
  return earlier.filter(a => isAnswer(a.reason) === answer).length >= cap
    ? "limit"
    : null;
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
 * Writes the claim link of a public request and its outbox email, in the caller's transaction, unless
 * this address already had CLAIM_LINKS_PER_DAY of them in the last 24 hours. The outbox payload names
 * the row only: the token is rebuilt when the email is sent.
 *
 * The count here is a plain read, so requests written at the same moment can all pass it; the
 * outbox makes the cap exact before it sends (claimLinkAllowed). It is not a locking count on
 * purpose: two locking reads of an empty range both take the gap, then both inserts wait on the
 * other's gap lock, and InnoDB rolls back a whole public request.
 *
 * Returns the new row's id, or null when the cap held it back or email is off.
 */
export async function issueClaimLink(
  db: Pick<Database, "select" | "insert">,
  input: { leadId: number; email: string; now?: Date }
): Promise<number | null> {
  if (!emailAvailable()) return null;
  const now = input.now ?? new Date();
  const email = input.email.trim().toLowerCase();
  if ((await publicLinks(db, linksSince(email, now))) >= CLAIM_LINKS_PER_DAY)
    return null;
  return writeClaimLink(db, { leadId: input.leadId, email, now });
}

/**
 * Whether the client was emailed about an answer: now, already in the last day, or not at all, because
 * their address has had its emails for the day ("limit") or this server cannot send email ("off").
 */
export type AnswerEmail = "queued" | "already" | "limit" | "off";

/**
 * Emails the client of a signed-out request a link to the artist's reply or quote, or a notice about a
 * quote, in the caller's transaction, within that kind's own limits. "already" means an email about this request went out
 * recently and still opens it; "limit" and "off" mean nobody has been told, so the artist must be.
 */
export async function emailAnswer(
  db: Pick<Database, "select" | "insert">,
  input: {
    leadId: number;
    email: string;
    reason: ClaimLinkReason;
    now?: Date;
  }
): Promise<AnswerEmail> {
  if (!emailAvailable()) return "off";
  const now = input.now ?? new Date();
  const { leadId, reason } = input;
  const email = input.email.trim().toLowerCase();
  const earlier = await answersIn(db, linksSince(email, now));
  const quotedAfter = +now - REPLY_AFTER_QUOTE_HOURS * 3_600_000;
  if (
    reason === "reply" &&
    earlier.some(
      a =>
        a.leadId === leadId &&
        isAnswer(a.reason) &&
        +fromMysql(a.createdAt) > quotedAfter
    )
  )
    return "already";
  const stopped = answerLimit(earlier, leadId, reason, now);
  if (stopped) return stopped;
  await writeClaimLink(db, { leadId, email, now, reason });
  return "queued";
}

const linksSince = (email: string, now: Date) =>
  and(
    eq(schema.leadClaimLinks.email, email),
    gt(
      schema.leadClaimLinks.createdAt,
      mysqlDateTime(new Date(now.getTime() - DAY_MS))
    )
  );

/** The link's row and its outbox email. */
async function writeClaimLink(
  db: Pick<Database, "insert">,
  input: { leadId: number; email: string; now: Date; reason?: ClaimLinkReason }
): Promise<number> {
  const { now, reason } = input;
  const random = randomBytes(32).toString("hex");
  const [inserted] = await db.insert(schema.leadClaimLinks).values({
    leadId: input.leadId,
    email: input.email,
    nonce: reason ? REASON_MARK[reason] + random.slice(1) : random,
    expiresAt: mysqlDateTime(
      new Date(now.getTime() + CLAIM_LINK_DAYS * DAY_MS)
    ),
    createdAt: mysqlDateTime(now),
  });
  const claimId = Number(inserted.insertId);
  await db.insert(schema.notificationOutbox).values({
    eventType: "lead_claim_link",
    status: "pending",
    payloadJson: JSON.stringify({ claimId, ...(reason ? { reason } : {}) }),
  });
  return claimId;
}

/** What an artist sees when a conversation has nobody on the other side and no request to answer. */
export const NOBODY_TO_ANSWER =
  "This person has no account to message. Use the contact details they gave you.";

/**
 * The signed-out request behind a conversation nobody has claimed, or null. The caller has already
 * checked that the conversation is this artist's.
 */
export async function unclaimedLead(
  db: Pick<Database, "query">,
  conversationId: number,
  artistId: string
) {
  const lead = await db.query.leads.findFirst({
    where: and(
      eq(schema.leads.conversationId, conversationId),
      eq(schema.leads.artistId, artistId),
      isNull(schema.leads.clientId)
    ),
    orderBy: desc(schema.leads.id),
  });
  return lead?.clientEmail?.includes("@") ? lead : null;
}

/**
 * Whether the artist's latest message or quote to a request nobody has claimed went out with no email:
 * the address had had its ANSWER_LINKS_PER_DAY. A reminder sent before it says nothing about it; one sent
 * since does open it. False once the request is claimed or an email went.
 */
export async function answerNotEmailed(
  db: Pick<Database, "query" | "select">,
  conversationId: number,
  artistId: string
): Promise<boolean> {
  const lead = await unclaimedLead(db, conversationId, artistId);
  if (!lead) return false;
  // the request itself is written with the artist's id as system rows, which are not an answer
  const [answer] = await db
    .select({
      createdAt: schema.messages.createdAt,
      messageType: schema.messages.messageType,
    })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.conversationId, conversationId),
        eq(schema.messages.senderId, artistId),
        inArray(schema.messages.messageType, ["text", "image", "session_plan"])
      )
    )
    .orderBy(desc(schema.messages.id))
    .limit(1);
  if (!answer?.createdAt) return false;
  const links = await db
    .select({
      nonce: schema.leadClaimLinks.nonce,
      createdAt: schema.leadClaimLinks.createdAt,
    })
    .from(schema.leadClaimLinks)
    .where(
      and(
        eq(schema.leadClaimLinks.leadId, lead.id),
        gt(
          schema.leadClaimLinks.createdAt,
          mysqlDateTime(new Date(+fromMysql(answer.createdAt) - DAY_MS))
        )
      )
    );
  const answeredAt = +fromMysql(answer.createdAt);
  // an earlier link counts only when emailAnswer held this email back because of it ("already")
  const own = answer.messageType === "session_plan" ? "quote" : "reply";
  const recent = answeredAt - REPLY_AFTER_QUOTE_HOURS * 3_600_000;
  return !links.some(link => {
    const reason = linkReason(link.nonce);
    const at = +fromMysql(link.createdAt);
    return (
      !!reason &&
      (at >= answeredAt ||
        reason === own ||
        (own === "reply" && isAnswer(reason) && at > recent))
    );
  });
}

/**
 * The client record a quote is kept under until its request is claimed (sessionPlans.clientId is
 * required). It has a name only: no email, no password and no sign-in, so nobody can open it, and the
 * conversation, request and address stay unlinked. linkLeadToUser moves the quote to the real client
 * and removes this record. The id matches the artist-made client records (client_...), so the same
 * clean-up applies to it.
 */
export const guestClientId = (leadId: number) => `client_lead_${leadId}`;
export const isGuestClientId = (id: string) => /^client_lead_\d+$/.test(id);

export async function ensureGuestClient(
  db: Pick<Database, "insert">,
  lead: { id: number; clientName: string }
): Promise<string> {
  const id = guestClientId(lead.id);
  await db
    .insert(schema.users)
    .values({
      id,
      name: lead.clientName,
      role: "client",
      hasCompletedOnboarding: 0,
    })
    .onDuplicateKeyUpdate({ set: { id } });
  return id;
}

/**
 * Moves a signed-out request to its client: the lead, its conversation and its consultation.
 * Used by auth.claimLead (password or Google) and auth.claimLeadByEmailLink, inside their writes.
 * Quotes the artist sent before the claim move too (ensureGuestClient). They are looked for after the
 * conversation row is written, the row sessionPlans.create locks, so a quote being sent at the same
 * moment is either moved here or made for the real client.
 */
export async function linkLeadToUser(
  db: Database,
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
  if (lead.conversationId) {
    const guest = guestClientId(lead.id);
    const moved = await db
      .update(schema.sessionPlans)
      .set({ clientId: userId })
      .where(
        and(
          eq(schema.sessionPlans.conversationId, lead.conversationId),
          eq(schema.sessionPlans.clientId, guest)
        )
      );
    if (Number(moved?.[0]?.affectedRows ?? 0) > 0) {
      const { removeUnusedPlaceholderClients } =
        await import("./appointmentService");
      await removeUnusedPlaceholderClients(db, [guest]);
    }
  }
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
