import { requireConversationAccess } from "../services/access";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { randomBytes } from "crypto";
import { protectedProcedure, router } from "../_core/trpc";
import * as db from "../db";
import { getDb, withDatabaseTransaction } from "../services/core";
import * as schema from "../../drizzle/schema";
import { eq, and, or, inArray, desc, ne, sql } from "drizzle-orm";
import * as pushService from "../services/pushService";
import { getClientRelationships, shareStudio } from "../services/userService";
import { toCounterpartIdentity } from "../services/identityService";
import { messagingBlocked } from "../services/safety";
import {
  CLIENT_HOLDER_TABLES,
  removeUnusedPlaceholderClients,
} from "../services/appointmentService";
import { importedEmailNoteId } from "../services/dataImport";
import { normalPhone } from "../../shared/importData";
import { getBusinessTimezone } from "../../shared/utils/timezone";

const isArtistRole = (role: string) => role === "artist" || role === "admin";

/** A database time ("YYYY-MM-DD HH:MM:SS", UTC) or an ISO string, as ms; NaN when unreadable. */
const utcMs = (value: string | Date | null | undefined) => {
  if (!value) return NaN;
  if (value instanceof Date) return value.getTime();
  const text = String(value).trim();
  return new Date(
    /([zZ]|[+-]\d\d:?\d\d)$/.test(text) ? text : `${text.replace(" ", "T")}Z`
  ).getTime();
};

/** How far a client's latest project has come, for the ring on People. */
export interface ClientProject {
  sessionPlanId: number | null;
  /** The project's name, else the sitting's title. */
  name: string;
  done: number;
  total: number;
}

/**
 * The client's latest project: their sittings that are not cancelled, grouped by quote (sessionPlanId),
 * else by project name, else each on its own; the group with the latest start wins. done counts its
 * completed sittings; total is the larger of the planned number and the sittings it has.
 */
export function latestProject(
  sittings: readonly {
    id: number;
    status: string;
    startTime: string;
    title?: string | null;
    projectName?: string | null;
    sessionPlanId?: number | null;
    sessionTotal?: number | null;
  }[]
): ClientProject | null {
  const groups = new Map<string, (typeof sittings)[number][]>();
  for (const s of sittings) {
    if (s.status === "cancelled") continue;
    const name = s.projectName?.trim();
    const key =
      s.sessionPlanId != null
        ? `plan:${s.sessionPlanId}`
        : name
          ? `name:${name.toLowerCase()}`
          : `one:${s.id}`;
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }
  let latest: (typeof sittings)[number][] | null = null;
  let latestAt = -Infinity;
  for (const list of Array.from(groups.values())) {
    const at = Math.max(
      ...list.map(s => utcMs(s.startTime)).filter(Number.isFinite)
    );
    if (at > latestAt) {
      latestAt = at;
      latest = list;
    }
  }
  if (!latest) return null;
  const named = latest.find(s => s.projectName?.trim()) ?? latest[0];
  return {
    sessionPlanId: latest[0].sessionPlanId ?? null,
    name: named.projectName?.trim() || named.title || "Sitting",
    done: latest.filter(s => s.status === "completed").length,
    total: Math.max(latest.length, ...latest.map(s => s.sessionTotal ?? 0)),
  };
}

/** A name as two people would compare it: trimmed, lower case, single spaces. */
export const normalName = (name: string) =>
  name.trim().toLowerCase().replace(/\s+/g, " ");

/** The note text that keeps an email the client record could not carry. */
export const keptEmailNote = (email: string) => `Email: ${email}`;

/** Someone already in the artist's list who looks like the person being added. */
export type DuplicateOf = {
  clientId: string;
  name: string | null;
  conversationId: number;
};
type ConversationRow = typeof schema.conversations.$inferSelect;
/** createClient's answer: the conversation with the person, as before. */
type CreatedClient = ConversationRow & { duplicateOf?: never };
/** createClient's answer when it found a likely twin and created nothing. */
export type DuplicateReply = { duplicateOf: DuplicateOf } & {
  [K in keyof ConversationRow]?: never;
};

/** Holder rows a conversation can carry that are not found by client id alone. */
const CONVERSATION_HOLDERS = [
  schema.messages,
  schema.appointments,
  schema.consultations,
  schema.leads,
  schema.sessionPlans,
  schema.designBriefs,
  schema.waitlistEntries,
  schema.rescheduleRequests,
] as const;

const KEEPS_PEOPLE = "Tattoi keeps people with messages, bookings or payments.";
/** How long after adding someone the artist can take it back. */
const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;

type Tx = Parameters<Parameters<typeof withDatabaseTransaction>[0]>[0];

/** Serialises adding and removing people for one artist: two quick taps cannot make twins. */
async function lockArtist(tx: Tx, artistId: string) {
  const [artist] = await tx
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.id, artistId))
    .for("update");
  if (!artist) throw new TRPCError({ code: "FORBIDDEN" });
}

/**
 * The first of the artist's own people who matches: the same email (already this artist's client),
 * the same name, or the same phone. A phone only counts for people the artist really works with, so
 * a number held by someone who is only a conversation row is never confirmed. Nobody outside the
 * artist's own conversations is ever looked at.
 */
async function findDuplicate(
  tx: Tx,
  artistId: string,
  wanted: { name: string; phone: string | null; sameEmail: string[] }
): Promise<DuplicateOf | null> {
  const threads: { id: number; clientId: string | null }[] = await tx
    .select({
      id: schema.conversations.id,
      clientId: schema.conversations.clientId,
    })
    .from(schema.conversations)
    .where(eq(schema.conversations.artistId, artistId));
  const threadOf = new Map<string, number>();
  for (const t of threads)
    if (t.clientId && t.clientId !== artistId) {
      const known = threadOf.get(t.clientId);
      if (known === undefined || t.id < known) threadOf.set(t.clientId, t.id);
    }
  const ids = Array.from(threadOf.keys());
  if (ids.length === 0) return null;
  const people: {
    id: string;
    name: string | null;
    phone: string | null;
    role: string;
  }[] = [];
  for (let i = 0; i < ids.length; i += 500)
    people.push(
      ...(await tx
        .select({
          id: schema.users.id,
          name: schema.users.name,
          phone: schema.users.phone,
          role: schema.users.role,
        })
        .from(schema.users)
        .where(inArray(schema.users.id, ids.slice(i, i + 500))))
    );
  const clients = people.filter(p => p.role === "client");
  const name = normalName(wanted.name);
  const phone = wanted.phone ? normalPhone(wanted.phone) : "";
  let match =
    clients.find(p => wanted.sameEmail.includes(p.id)) ??
    clients.find(p => p.name && normalName(p.name) === name);
  if (!match && phone.replace(/\D/g, "").length >= 6) {
    // Only people with this very number are asked about, so the artist's lock is never held
    // through a relationship lookup over their whole list.
    const samePhone = clients.filter(
      p => !!p.phone && normalPhone(p.phone.trim()) === phone
    );
    if (samePhone.length > 0) {
      const { related } = await getClientRelationships(
        tx,
        artistId,
        samePhone.map(p => p.id)
      );
      match = samePhone.find(p => related.has(p.id));
    }
  }
  return match
    ? {
        clientId: match.id,
        name: match.name,
        conversationId: threadOf.get(match.id)!,
      }
    : null;
}

/* ------------------------------------------------------------ message search */

/** The longest snippet a search result carries. */
export const SEARCH_SNIPPET_MAX = 140;

/**
 * A LIKE pattern that finds `q` anywhere, with LIKE's own characters taken literally: backslash
 * first (it is the escape character), then % and _. Without this, "%" would match every message.
 */
export function containsPattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
}

/**
 * At most `max` characters of the message around the first match of `q`, whitespace folded to single
 * spaces, with an ellipsis where text was cut. Counted in characters, so an emoji is never split. When
 * the database matched in a way plain lower-casing cannot see (accents), the start is shown.
 */
export function searchSnippet(
  content: string,
  q: string,
  max = SEARCH_SNIPPET_MAX
): string {
  const chars = Array.from(content.replace(/\s+/g, " ").trim());
  if (chars.length <= max) return chars.join("");
  const lower = chars.map(c => c.toLowerCase());
  // folded like the content, so "see  you" still finds "see you" in the folded text
  const needle = Array.from(q.trim().replace(/\s+/g, " ")).map(c =>
    c.toLowerCase()
  );
  let at = 0;
  find: for (let i = 0; i + needle.length <= lower.length; i++) {
    for (let j = 0; j < needle.length; j++)
      if (lower[i + j] !== needle[j]) continue find;
    at = i;
    break;
  }
  let start = Math.max(
    0,
    Math.min(at - Math.floor((max - needle.length) / 2), chars.length - max)
  );
  let end = start + max;
  const lead = start > 0;
  const tail = end < chars.length;
  if (lead) start += 1;
  if (tail) end -= 1;
  return `${lead ? "…" : ""}${chars.slice(start, end).join("").trim()}${tail ? "…" : ""}`;
}

/** A database time ("YYYY-MM-DD HH:MM:SS", UTC) or a Date, as ISO; null when unreadable. */
const isoTime = (value: string | Date | null | undefined) => {
  const ms = utcMs(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

export const searchInput = z.object({
  q: z.string().trim().min(2).max(100),
  limit: z.number().int().min(1).max(50).default(20),
});

/** One message that matched: where it is and a short piece of it. No names, emails or phones. */
export interface MessageSearchHit {
  messageId: number;
  conversationId: number;
  createdAt: string | null;
  fromMe: boolean;
  snippet: string;
}

export const conversationsRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const convos = await db.getConversationsForUser(ctx.user.id, ctx.user.role);
    const artistViewer = isArtistRole(ctx.user.role);
    const database = artistViewer ? await getDb() : null;
    const relationships = database
      ? await getClientRelationships(
          database,
          ctx.user.id,
          convos.map(c => c.clientId)
        )
      : null;

    // Fetch user details for each conversation
    const enriched = await Promise.all(
      convos.map(async conv => {
        const otherUserId = ((artistViewer ? conv.clientId : conv.artistId) ||
          "") as string;
        const identity = await db.resolveIdentity(otherUserId, "user");
        // An artist sees a client's email and phone only once they really
        // work together.
        const otherUser = identity
          ? toCounterpartIdentity(identity, {
              email: !!relationships?.related.has(otherUserId),
              phone: !!relationships?.related.has(otherUserId),
              unclaimed: !!relationships?.unclaimed.has(otherUserId),
            })
          : undefined;

        // for a client: the artist's zone, so times they offer are said on the artist's clock
        let artistTimeZone: string | null = null;
        if (ctx.user.role === "client" && otherUser) {
          const settings = await db.getArtistSettings(otherUserId);
          if (settings?.displayName) {
            otherUser.name = settings.displayName;
          }
          artistTimeZone = getBusinessTimezone(settings?.timeZone);
          // Expose funnel banner, slug, and keywords for client profile cards
          (otherUser as any).publicSlug = settings?.publicSlug || null;
          (otherUser as any).funnelBannerUrl =
            settings?.funnelBannerUrl || null;
          (otherUser as any).keywords = settings?.keywords || null;
        }

        const unreadCount = await db.getUnreadMessageCount(
          conv.id,
          ctx.user.id
        );

        return {
          ...conv,
          otherUser,
          unreadCount,
          artistTimeZone,
        };
      })
    );

    return enriched;
  }),
  /**
   * Words inside the caller's own conversations, newest first. Visibility is that of messages.list:
   * a participant (artist or client) reads their whole thread. Only written text is searched, so
   * system lines, payments and quotes never match. Names come from conversations.list, which keeps
   * the contact-privacy rules, so a hit carries none.
   */
  search: protectedProcedure
    .input(searchInput)
    .query(async ({ input, ctx }): Promise<MessageSearchHit[]> => {
      const database = await getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const me = ctx.user.id;
      const m = schema.messages;
      const c = schema.conversations;
      const rows: {
        id: number;
        conversationId: number;
        senderId: string;
        content: string;
        createdAt: string | null;
      }[] = await database
        .select({
          id: m.id,
          conversationId: m.conversationId,
          senderId: m.senderId,
          content: m.content,
          createdAt: m.createdAt,
        })
        .from(m)
        .innerJoin(c, eq(c.id, m.conversationId))
        .where(
          and(
            or(eq(c.artistId, me), eq(c.clientId, me)),
            eq(m.messageType, "text"),
            sql`${m.content} LIKE ${containsPattern(input.q)} ESCAPE '\\\\'`
          )
        )
        .orderBy(desc(m.createdAt), desc(m.id))
        .limit(input.limit);
      return rows.map(row => ({
        messageId: row.id,
        conversationId: row.conversationId,
        createdAt: isoTime(row.createdAt),
        fromMe: row.senderId === me,
        snippet: searchSnippet(row.content, input.q),
      }));
    }),
  getOrCreate: protectedProcedure
    .input(
      z.object({
        artistId: z.string(),
        clientId: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (
        (ctx.user.role === "client" && ctx.user.id !== input.clientId) ||
        (["artist", "admin"].includes(ctx.user.role) &&
          ctx.user.id !== input.artistId) ||
        !["client", "artist", "admin"].includes(ctx.user.role)
      )
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You must be a participant in the conversation.",
        });
      const existing = await db.getConversation(input.artistId, input.clientId);
      if (existing) return existing;

      const notAllowed = new TRPCError({
        code: "FORBIDDEN",
        message: "You can't start a conversation with this person.",
      });
      if (input.artistId === input.clientId) throw notAllowed;

      if (ctx.user.role === "client") {
        // A client may write to any real artist.
        const artist = await db.getUser(input.artistId);
        if (!artist || !isArtistRole(artist.role)) throw notAllowed;
      } else {
        // An artist may only open a conversation with someone they already
        // work with; otherwise any user id would become a "client" of theirs.
        const database = await getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const target = await db.getUser(input.clientId);
        if (!target) throw notAllowed;
        const { related } = await getClientRelationships(
          database,
          ctx.user.id,
          [target.id]
        );
        const allowed =
          (target.role === "client" && related.has(target.id)) ||
          (await shareStudio(database, ctx.user.id, target.id));
        if (!allowed) throw notAllowed;
      }

      return db.createConversation(input);
    }),
  getById: protectedProcedure
    .input(z.number())
    .query(async ({ input, ctx }) => {
      const conversation = await db.getConversationById(input);

      if (!conversation) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Conversation not found",
        });
      }

      // Verify user is part of this conversation
      if (
        conversation.artistId !== ctx.user.id &&
        conversation.clientId !== ctx.user.id
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not authorized to view this conversation",
        });
      }

      // Get the other user's details
      const otherUserId = ((ctx.user.id === conversation.artistId
        ? conversation.clientId
        : conversation.artistId) || "") as string;
      const identity = await db.resolveIdentity(otherUserId, "user");
      const database =
        ctx.user.id === conversation.artistId ? await getDb() : null;
      const relationships = database
        ? await getClientRelationships(database, ctx.user.id, [otherUserId])
        : null;
      const otherUser = identity
        ? toCounterpartIdentity(identity, {
            email: !!relationships?.related.has(otherUserId),
            phone: !!relationships?.related.has(otherUserId),
            unclaimed: !!relationships?.unclaimed.has(otherUserId),
          })
        : undefined;

      if (ctx.user.id === conversation.clientId && otherUser) {
        const settings = await db.getArtistSettings(otherUserId);
        if (settings?.displayName) {
          otherUser.name = settings.displayName;
        }
      }

      return {
        ...conversation,
        otherUser,
      };
    }),
  markAsRead: protectedProcedure
    .input(
      z.union([
        z.number(),
        z.object({
          conversationId: z.number().int().positive(),
          messageIds: z.array(z.number().int().positive()).min(1).max(100),
        }),
      ])
    )
    .mutation(async ({ input, ctx }) => {
      const conversationId =
        typeof input === "number" ? input : input.conversationId;
      const database = await getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await requireConversationAccess(database, conversationId, ctx.user.id);
      await db.markMessagesAsRead(
        conversationId,
        ctx.user.id,
        typeof input === "number" ? undefined : input.messageIds
      );
      if (ctx.user.role === "artist" || ctx.user.role === "admin") {
        await db.markConsultationAsViewed(conversationId);
      }
      return { success: true };
    }),
  pinConsultation: protectedProcedure
    .input(
      z.object({
        conversationId: z.number(),
        consultationId: z.number().nullable(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Verify ownership
      const conversation = await db.getConversationById(input.conversationId);
      if (!conversation) throw new TRPCError({ code: "NOT_FOUND" });

      // Only artist should be able to pin? Or both? User said "artist should have the option to Pin it"
      if (ctx.user.id !== conversation.artistId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the artist can pin a request.",
        });
      }

      // Update conversation
      await db.pinConsultation(input.conversationId, input.consultationId);

      return { success: true };
    }),

  /**
   * Get media (images) associated with a client
   * Fetches reference images and body placement images from leads
   */
  getClientMedia: protectedProcedure
    .input(
      z.object({
        clientId: z.string(),
      })
    )
    .query(async ({ input, ctx }) => {
      const database = await getDb();
      if (!database) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database connection failed",
        });
      }

      // Get leads for this client with the current artist
      const leads = await database.query.leads.findMany({
        where: and(
          eq(schema.leads.artistId, ctx.user.id),
          or(
            eq(schema.leads.clientId, input.clientId),
            eq(
              schema.leads.clientEmail,
              // Get email from users table
              database
                .select({ email: schema.users.email })
                .from(schema.users)
                .where(eq(schema.users.id, input.clientId))
                .limit(1)
            )
          )
        ),
      });

      // Collect all images from leads
      const referenceImages: {
        url: string;
        type: "reference";
        leadId: number;
      }[] = [];
      const bodyPlacementImages: {
        url: string;
        type: "body_placement";
        leadId: number;
      }[] = [];

      for (const lead of leads) {
        // Parse reference images
        if (lead.referenceImages) {
          try {
            const images = JSON.parse(lead.referenceImages);
            if (Array.isArray(images)) {
              images.forEach((url: string) => {
                referenceImages.push({
                  url,
                  type: "reference",
                  leadId: lead.id,
                });
              });
            }
          } catch (e) {
            console.error("Failed to parse referenceImages:", e);
          }
        }

        // Parse body placement images
        if (lead.bodyPlacementImages) {
          try {
            const images = JSON.parse(lead.bodyPlacementImages);
            if (Array.isArray(images)) {
              images.forEach((url: string) => {
                bodyPlacementImages.push({
                  url,
                  type: "body_placement",
                  leadId: lead.id,
                });
              });
            }
          } catch (e) {
            console.error("Failed to parse bodyPlacementImages:", e);
          }
        }
      }

      return {
        referenceImages,
        bodyPlacementImages,
        totalCount: referenceImages.length + bodyPlacementImages.length,
      };
    }),

  /**
   * Get list of clients for the current artist
   * Used by promotions feature to send promotions to specific clients
   */
  getClients: protectedProcedure
    .input(
      z
        .object({
          location: z.string().optional(),
          minTlv: z.number().optional(),
          maxTlv: z.number().optional(),
          birthMonth: z.number().optional(), // 1-12
          minSittings: z.number().optional(),
          maxSittings: z.number().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      if (ctx.user.role !== "artist" && ctx.user.role !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only artists can access client list",
        });
      }

      const database = await getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const convos = await db.getConversationsForUser(ctx.user.id, "artist");

      // Get unique clients from conversations
      const clientIdsSet = new Set(convos.map(c => c.clientId));
      const clientIds = Array.from(clientIdsSet).filter(Boolean) as string[];
      if (clientIds.length === 0) return [];

      // Fetch all relevant appointments at once to construct TLV and sittings
      const allAppointments = await database.query.appointments.findMany({
        where: and(
          eq(schema.appointments.artistId, ctx.user.id),
          inArray(schema.appointments.clientId, clientIds)
        ),
      });

      // Batch-fetch leads for all clients (for hasLead detection)
      const allLeads = await database.query.leads.findMany({
        where: and(
          eq(schema.leads.artistId, ctx.user.id),
          inArray(schema.leads.clientId, clientIds)
        ),
        columns: { clientId: true },
      });
      const clientsWithLeads = new Set(
        allLeads.map(l => l.clientId).filter(Boolean)
      );

      // A quote out and a place on the waitlist, both with this artist only. These are labels: if
      // they cannot be read the list still shows, without them.
      let quoteSent = new Set<string>();
      let onWaitlist = new Set<string>();
      try {
        const [plans, waiting] = await Promise.all([
          database
            .select({ clientId: schema.sessionPlans.clientId })
            .from(schema.sessionPlans)
            .where(
              and(
                eq(schema.sessionPlans.artistId, ctx.user.id),
                inArray(schema.sessionPlans.clientId, clientIds),
                eq(schema.sessionPlans.status, "pending")
              )
            ),
          database
            .select({ clientId: schema.waitlistEntries.clientId })
            .from(schema.waitlistEntries)
            .where(
              and(
                eq(schema.waitlistEntries.artistId, ctx.user.id),
                inArray(schema.waitlistEntries.clientId, clientIds),
                inArray(schema.waitlistEntries.status, ["waiting", "offered"]),
                // a last-minute slot offer is not a place on the waitlist
                ne(schema.waitlistEntries.source, "slot_offer")
              )
            ),
        ]);
        quoteSent = new Set(plans.map(p => p.clientId));
        onWaitlist = new Set(waiting.map(w => w.clientId));
      } catch (error) {
        console.error(
          "[getClients] Quote and waitlist labels not read:",
          error
        );
      }

      // The artist's own tags on each person. They can be health facts, so
      // they are read for this artist only and never sent to clients.
      const tagsOf = new Map<string, string[]>();
      try {
        const tagRows: { clientId: string; tag: string }[] = await database
          .select({
            clientId: schema.clientTags.clientId,
            tag: schema.clientTags.tag,
          })
          .from(schema.clientTags)
          .where(
            and(
              eq(schema.clientTags.artistId, ctx.user.id),
              inArray(schema.clientTags.clientId, clientIds)
            )
          );
        for (const row of tagRows) {
          const list = tagsOf.get(row.clientId);
          if (list) list.push(row.tag);
          else tagsOf.set(row.clientId, [row.tag]);
        }
      } catch (error) {
        console.error("[getClients] Client tags not read:", error);
      }

      // When each person first started a conversation with this artist.
      const addedAt = new Map<string, number>();
      for (const c of convos) {
        const at = utcMs(c.createdAt);
        if (!c.clientId || !Number.isFinite(at)) continue;
        const known = addedAt.get(c.clientId);
        if (known === undefined || at < known) addedAt.set(c.clientId, at);
      }

      const now = Date.now();
      // Contact and personal details only for people the artist really works with.
      const { related } = await getClientRelationships(
        database,
        ctx.user.id,
        clientIds
      );

      const clientsData = await Promise.all(
        clientIds.map(async clientId => {
          const found = await db.getUser(clientId);
          if (!found) return null;
          // Someone who is only a conversation row shows as a name and
          // picture until they write, book or pay.
          const profileAvailable = related.has(clientId);
          const user = profileAvailable
            ? found
            : {
                ...found,
                email: null,
                phone: null,
                gender: null,
                birthday: null,
                city: null,
                country: null,
              };

          // Apply direct demographic filters (location, birthday) safely
          if (input?.location) {
            const cityMatch = user.city
              ? user.city.toLowerCase().includes(input.location.toLowerCase())
              : false;
            const countryMatch = user.country
              ? user.country
                  .toLowerCase()
                  .includes(input.location.toLowerCase())
              : false;
            if (!cityMatch && !countryMatch) return null;
          }
          if (input?.birthMonth && user.birthday) {
            const bMonth = new Date(user.birthday).getMonth() + 1;
            if (bMonth !== input.birthMonth) return null;
          }

          const clientAppts = allAppointments.filter(
            a => a.clientId === clientId
          );

          let tlv = 0;
          let sittings = 0;
          // confirmed only, as the calendar shows them; a date still waiting on its deposit is pending
          let hasUpcoming = false;
          let hasPendingBooking = false;

          for (const appt of clientAppts) {
            if (appt.status === "completed") {
              sittings += 1;
            }
            // Read as instants: the stored "YYYY-MM-DD HH:MM:SS" does not sort against ISO text
            if (utcMs(appt.startTime) > now) {
              if (appt.status === "confirmed") hasUpcoming = true;
              else if (appt.status === "pending") hasPendingBooking = true;
            }
            // amountPaid is stored as whole dollars (int), not cents
            if (appt.clientPaid === 1 && appt.amountPaid) {
              tlv += appt.amountPaid;
            } else if (appt.clientPaid === 1 && appt.price) {
              tlv += appt.price; // fallback if amountPaid isn't recorded but it is checked out
            }
          }

          if (input?.minTlv !== undefined && tlv < input.minTlv) return null;
          if (input?.maxTlv !== undefined && tlv > input.maxTlv) return null;
          if (input?.minSittings !== undefined && sittings < input.minSittings)
            return null;
          if (input?.maxSittings !== undefined && sittings > input.maxSittings)
            return null;

          // Use pushService to check subscription status (SSOT)
          const hasPushSubscription =
            await pushService.hasActiveSubscription(clientId);

          return {
            id: user.id,
            name: user.name,
            email: user.email,
            phone: user.phone,
            city: user.city,
            country: user.country,
            gender: user.gender,
            birthday: user.birthday,
            avatar: user.avatar,
            tlv,
            sittings,
            hasUpcoming,
            hasPendingBooking,
            hasLead: clientsWithLeads.has(clientId),
            hasPushSubscription,
            profileAvailable,
            addedAt: addedAt.has(clientId)
              ? new Date(addedAt.get(clientId)!).toISOString()
              : null,
            project: latestProject(clientAppts),
            quoteSent: quoteSent.has(clientId),
            onWaitlist: onWaitlist.has(clientId),
            tags: (tagsOf.get(clientId) ?? []).sort((a, b) =>
              a.localeCompare(b)
            ),
          };
        })
      );

      return clientsData.filter(Boolean);
    }),

  bulkMessageClients: protectedProcedure
    .input(
      z.object({
        clientIds: z.array(z.string()).max(1000),
        messageContent: z.string().trim().min(1).max(5000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.role !== "artist" && ctx.user.role !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only artists can bulk message clients",
        });
      }

      const database = await getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Real clients of this artist only: a conversation row alone is
      // something the artist can create, so it does not make someone a
      // recipient.
      const requested = Array.from(new Set(input.clientIds));
      const { related } = await getClientRelationships(
        database,
        ctx.user.id,
        requested
      );
      const recipients = requested.filter(id => related.has(id));

      // A broadcast is a promotion. Someone who unsubscribed from promotions,
      // or has every promotion channel switched off, does not get one. A row
      // with both channels off is all an unsubscribe leaves behind, so that
      // is what counts; no row at all means they never said no.
      const preferences: { userId: string; sms: number; push: number }[] =
        recipients.length > 0
          ? await database
              .select({
                userId: schema.offerPreferences.userId,
                sms: schema.offerPreferences.sms,
                push: schema.offerPreferences.push,
              })
              .from(schema.offerPreferences)
              .where(inArray(schema.offerPreferences.userId, recipients))
          : [];
      const promotionsOff = new Set(
        preferences.filter(p => !p.sms && !p.push).map(p => p.userId)
      );

      let successfullySent = 0;
      let optedOut = 0;

      for (const clientId of recipients) {
        if (promotionsOff.has(clientId)) {
          optedOut++;
          continue;
        }
        // A block in either direction stops broadcasts as well as direct messages.
        if (await messagingBlocked(database, ctx.user.id, clientId)) continue;
        // Already confirmed as this artist's client above (a lead,
        // consultation or plan can come before any chat), so a missing chat
        // is opened rather than the client silently skipped.
        const conversation =
          (await db.getConversation(ctx.user.id, clientId)) ??
          (await db.createConversation({ artistId: ctx.user.id, clientId }));
        if (!conversation) continue;

        // Push actual message payload to the conversation thread directly
        await db.createMessage({
          conversationId: conversation.id,
          senderId: ctx.user.id,
          content: input.messageContent,
          messageType: "text",
        });

        successfullySent++;
      }

      return {
        success: true,
        count: successfullySent,
        /** Selected people who were not messaged, for any reason. */
        skipped: requested.length - successfullySent,
        /** Of those, the ones with promotions switched off. */
        optedOut,
        /** Of those, the ones who are not this artist's clients. */
        notClients: requested.length - recipients.length,
      };
    }),

  createClient: protectedProcedure
    .input(
      z.object({
        name: z.string().trim().min(1, "Add a name").max(120),
        email: z
          .string()
          .trim()
          .toLowerCase()
          .max(320)
          .nullish()
          .transform(value => value || null)
          .pipe(z.string().email("Check the email address").nullable()),
        phone: z
          .string()
          .trim()
          .max(20)
          .nullish()
          .transform(value => value || null),
        /** Look for this person among the artist's own people first. Off for older screens. */
        checkDuplicates: z.boolean().default(false),
        /** The artist saw the likely twin and wants a separate record anyway. */
        allowDuplicate: z.boolean().default(false),
      })
    )
    .mutation(
      async ({ input, ctx }): Promise<CreatedClient | DuplicateReply> => {
        if (ctx.user.role !== "artist" && ctx.user.role !== "admin") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only artists can create clients",
          });
        }
        const artistId = ctx.user.id;

        return withDatabaseTransaction(async tx => {
          await lockArtist(tx, artistId);

          // An email the artist types proves nothing about the account behind
          // it, so an existing account is only reused when it is already this
          // artist's client.
          const matches: { id: string }[] = input.email
            ? await tx
                .select({ id: schema.users.id })
                .from(schema.users)
                .where(eq(schema.users.email, input.email))
                .limit(20)
            : [];
          const { related } = await getClientRelationships(
            tx,
            artistId,
            matches.map(m => m.id)
          );
          const known = matches.find(m => related.has(m.id));

          // The artist's own note that keeps this address on a record that
          // could not carry it (an earlier add or an import).
          const noteId = input.email
            ? importedEmailNoteId(artistId, input.email)
            : null;
          const [keptNote] = noteId
            ? await tx
                .select({ clientId: schema.clientNotes.clientId })
                .from(schema.clientNotes)
                .where(
                  and(
                    eq(schema.clientNotes.id, noteId),
                    eq(schema.clientNotes.artistId, artistId)
                  )
                )
                .limit(1)
            : [];

          if (input.checkDuplicates && !input.allowDuplicate) {
            const duplicateOf = await findDuplicate(tx, artistId, {
              name: input.name,
              phone: input.phone,
              sameEmail: [known?.id, keptNote?.clientId].filter(
                (id): id is string => !!id
              ),
            });
            if (duplicateOf) return { duplicateOf } as DuplicateReply;
          }

          let clientId: string;
          if (known && !input.allowDuplicate) {
            clientId = known.id;
          } else {
            clientId = `client_${Date.now()}_${randomBytes(6).toString("hex")}`;
            const emailTaken = matches.length > 0;
            await tx.insert(schema.users).values({
              id: clientId,
              name: input.name,
              // Sign-in finds accounts by email, so a second record must not
              // carry an email that already belongs to someone.
              email: emailTaken ? null : input.email,
              phone: input.phone,
              role: "client",
              hasCompletedOnboarding: 1,
            });
            // The address the artist typed is kept as their own note instead.
            // Nothing in the answer says whether an account held it: the new
            // record looks the same either way.
            if (emailTaken && input.email && noteId)
              await tx.insert(schema.clientNotes).values({
                // One note per artist and address marks the record a later
                // import finds; a deliberate twin gets its own.
                id: keptNote
                  ? importedEmailNoteId(artistId, `${input.email}\n${clientId}`)
                  : noteId,
                artistId,
                clientId,
                note: keptEmailNote(input.email),
              });
          }

          const [existing] = await tx
            .select()
            .from(schema.conversations)
            .where(
              and(
                eq(schema.conversations.artistId, artistId),
                eq(schema.conversations.clientId, clientId)
              )
            )
            .limit(1);
          if (existing) return existing;
          const [created] = await tx
            .insert(schema.conversations)
            .values({ artistId, clientId });
          const [conversation] = await tx
            .select()
            .from(schema.conversations)
            .where(eq(schema.conversations.id, Number(created.insertId)))
            .limit(1);
          if (!conversation)
            throw new TRPCError({
              code: "CONFLICT",
              message: "We couldn't add this person. Try again.",
            });
          return conversation;
        });
      }
    ),

  /**
   * Undo for "Add someone": removes a person the artist added by hand moments ago, before anything
   * happened with them. Only a never-signed-in record made by this artist in the last 24 hours, with
   * no messages, bookings, requests or payments anywhere, and no other artist's conversation, can
   * go. Everything is checked again under the artist's lock, and the users row is removed only by
   * removeUnusedPlaceholderClients, which checks the holders once more.
   */
  removeClient: protectedProcedure
    .input(z.object({ clientId: z.string().min(1).max(64) }))
    .mutation(async ({ input, ctx }) => {
      if (!isArtistRole(ctx.user.role))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only artists can remove people from their list.",
        });
      const artistId = ctx.user.id;
      const { clientId } = input;
      const gone = () =>
        new TRPCError({
          code: "NOT_FOUND",
          message: "This person can't be removed from here.",
        });
      // Added by hand only: imported records and real accounts never go this way.
      if (!clientId.startsWith("client_")) throw gone();

      return withDatabaseTransaction(async tx => {
        await lockArtist(tx, artistId);
        const [person] = await tx
          .select({
            id: schema.users.id,
            role: schema.users.role,
            password: schema.users.password,
            clerkId: schema.users.clerkId,
            googleSub: schema.users.googleSub,
            loginMethod: schema.users.loginMethod,
            createdAt: schema.users.createdAt,
          })
          .from(schema.users)
          .where(eq(schema.users.id, clientId))
          .for("update");
        const createdAt = utcMs(person?.createdAt);
        if (
          !person ||
          person.role !== "client" ||
          person.password != null ||
          person.clerkId != null ||
          person.googleSub != null ||
          person.loginMethod != null ||
          !Number.isFinite(createdAt) ||
          Date.now() - createdAt > UNDO_WINDOW_MS
        )
          throw gone();

        const threads: { id: number; artistId: string }[] = await tx
          .select({
            id: schema.conversations.id,
            artistId: schema.conversations.artistId,
          })
          .from(schema.conversations)
          .where(eq(schema.conversations.clientId, clientId));
        if (threads.length === 0 || threads.some(t => t.artistId !== artistId))
          throw gone();
        const threadIds = threads.map(t => t.id);

        const refuse = () =>
          new TRPCError({ code: "CONFLICT", message: KEEPS_PEOPLE });
        for (const table of CONVERSATION_HOLDERS) {
          const [row] = await tx
            .select({ id: table.id })
            .from(table as typeof schema.messages)
            .where(inArray(table.conversationId, threadIds))
            .limit(1);
          if (row) throw refuse();
        }
        for (const table of CLIENT_HOLDER_TABLES) {
          const [row] = await tx
            .select({ clientId: table.clientId })
            .from(table as typeof schema.appointments)
            .where(eq(table.clientId, clientId))
            .limit(1);
          if (row) throw refuse();
        }

        const mine = <
          T extends typeof schema.clientNotes | typeof schema.clientTags,
        >(
          table: T
        ) => and(eq(table.artistId, artistId), eq(table.clientId, clientId));
        await tx.delete(schema.clientNotes).where(mine(schema.clientNotes));
        await tx.delete(schema.clientTags).where(mine(schema.clientTags));
        await tx
          .delete(schema.conversations)
          .where(
            and(
              inArray(schema.conversations.id, threadIds),
              eq(schema.conversations.artistId, artistId)
            )
          );
        await removeUnusedPlaceholderClients(tx, [clientId]);
        return { removed: true as const };
      });
    }),

  deleteAllClientsForArtist: protectedProcedure.mutation(async ({ ctx }) => {
    if (ctx.user.role !== "artist" && ctx.user.role !== "admin") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Only artists can delete their clients list",
      });
    }

    // Removes the artist's own unpaid bookings and conversations. It refuses
    // while sittings are coming up or money is involved, and never touches
    // client accounts, paid bookings or signed forms.
    return db.deleteAllClientsForArtist(ctx.user.id);
  }),
});
