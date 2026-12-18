import { confirmedOutsideHoursInput } from "../services/businessHoursGuard";
import { artistCanAcceptPayments } from "../services/artistPaymentReadiness";
import { effectivePaymentTier } from "../services/paymentEntitlements";
import { z } from "zod";
import { and, eq, desc, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../_core/trpc";
import { withDatabaseTransaction, getDb } from "../services/core";
import { requireArtist, requireConversationAccess } from "../services/access";
import * as schema from "../../drizzle/schema";
import { calculateTransactionFees } from "../domain/fees";
import { firstBusyConflict, WRITER_KINDS } from "../services/busyTime";
import { assertOfferAvailable } from "../domain/waitlist";
import {
  MAX_OFFER_PEOPLE,
  sendOffer,
  withdrawOffers,
} from "../services/waitlistOffers";
const mysql = (date: Date) => date.toISOString().slice(0, 19).replace("T", " ");
const rowId = z.object({ id: z.number().int().positive() });

/** One time offered: when, how long, what it costs, how long the people have to answer. */
const offerTerms = {
  startsAt: z.string().datetime(),
  durationMinutes: z.number().int().min(15).max(1440),
  estimateCents: z.number().int().min(100).max(10000000),
  depositCents: z.number().int().min(100),
  expiresInHours: z.number().int().min(1).max(72),
  confirmedOutsideHours: confirmedOutsideHoursInput,
  /** The zone the offer was entered in; business hours are judged there. */
  timeZone: z.string().max(64).optional(),
};

/** Why one person could not be sent an offer, in the artist's words. */
const SKIP_WORDS = {
  not_found: "This entry is not on your waitlist.",
  not_waiting: "This entry cannot receive another offer.",
  live_offer:
    "They already have an offer waiting for an answer. Take it back first.",
} as const;

/** A service the client may name when joining: one the artist shows to clients, matched by name. */
export function findWaitlistService(
  raw: unknown,
  name: string
): { name: string; durationHint: number | null } | null {
  let rows = raw;
  if (typeof rows === "string") {
    try {
      rows = JSON.parse(rows);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(rows)) return null;
  const wanted = name.trim().toLocaleLowerCase("en-AU");
  for (const row of rows) {
    if (!row || typeof row !== "object" || row.showInFunnel === false) continue;
    const own = typeof row.name === "string" ? row.name.trim() : "";
    if (!own || own.toLocaleLowerCase("en-AU") !== wanted) continue;
    const minutes = Math.round(Number(row.duration));
    return {
      name: own.slice(0, 255),
      durationHint:
        Number.isFinite(minutes) && minutes > 0 && minutes <= 1440
          ? minutes
          : null,
    };
  }
  return null;
}

/** Time to pay that a quote accepted from an offer always has, unless its sitting starts sooner. */
export const ACCEPT_GRACE_MINUTES = 30;

/**
 * When a quote accepted from an offer lapses: when the offer would have closed, but never less than
 * ACCEPT_GRACE_MINUTES after accepting (someone who accepts at the last minute still has time to pay),
 * and never after the sitting starts. Stored form, UTC.
 */
export function quoteExpiry(
  offerExpiresAt: string,
  startsAt: string,
  now: Date
) {
  const at = (value: string) =>
    +new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  const until = Math.min(
    at(startsAt),
    Math.max(at(offerExpiresAt), +now + ACCEPT_GRACE_MINUTES * 60000)
  );
  return mysql(new Date(until));
}

/** A stored time ("2026-12-18 09:30:00", UTC) as ISO with Z; null when it cannot be read. */
function isoUtc(value: string | null): string | null {
  if (!value) return null;
  const at = new Date(
    value.includes("T") ? value : value.replace(" ", "T") + "Z"
  );
  return Number.isFinite(at.getTime()) ? at.toISOString() : null;
}

interface WaitlistListRow {
  id: number;
  conversationId: number;
  note: string;
  status: "waiting" | "offered" | "accepted" | "declined" | "cancelled";
  startsAt: string | null;
  durationMinutes: number | null;
  estimateCents: number | null;
  depositCents: number | null;
  expiresAt: string | null;
  sessionPlanId: number | null;
  offerGroupId: string | null;
  offeredAt: string | null;
  createdAt: string | null;
  serviceName: string | null;
  durationHint: number | null;
  clientId: string;
  artistId: string;
  name: string | null;
  avatar: string | null;
  businessName: string | null;
  displayName: string | null;
  planStatus: string | null;
}

/** What every viewer of an entry sees. */
function baseRow(r: WaitlistListRow, now: string) {
  return {
    id: r.id,
    conversationId: r.conversationId,
    note: r.note,
    status: r.status,
    startsAt: r.startsAt,
    durationMinutes: r.durationMinutes,
    estimateCents: r.estimateCents,
    depositCents: r.depositCents,
    expiresAt: r.expiresAt,
    sessionPlanId: r.sessionPlanId,
    planStatus: r.planStatus,
    /** When they joined, ISO with Z. */
    createdAt: isoUtc(r.createdAt),
    serviceName: r.serviceName,
    /** The service's length in minutes when they joined; a hint, not a booking. */
    durationHint: r.durationHint,
    /** The other person: the client for the artist, the artist for a client. */
    name: r.name,
    avatar: r.avatar,
    expired: r.status === "offered" && (!r.expiresAt || r.expiresAt <= now),
  };
}

type WaitlistView = ReturnType<typeof baseRow> & {
  /** Artist view only. */
  clientId?: string;
  clientAvatar?: string | null;
  /** Artist view only: one time offered to several people shares a group. */
  offerGroupId?: string | null;
  /** Artist view only: when the offer was sent, ISO with Z. */
  offeredAt?: string | null;
  /** Client view only. */
  artistName?: string;
  artistAvatar?: string | null;
};

/**
 * One waitlist entry as its viewer sees it. The artist sees who the person is (their id and photo);
 * a client sees only the artist, by the name and photo the artist's pay page uses, and never an id.
 */
function waitlistRow(
  r: WaitlistListRow,
  artist: boolean,
  now: string
): WaitlistView {
  const row = baseRow(r, now);
  if (artist)
    return {
      ...row,
      clientId: r.clientId,
      clientAvatar: r.avatar,
      offerGroupId: r.offerGroupId ?? null,
      offeredAt: isoUtc(r.offeredAt ?? null),
    };
  return {
    ...row,
    artistName: r.businessName || r.displayName || r.name || "Your artist",
    artistAvatar: r.avatar,
  };
}

export const waitlistRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database unavailable");
    const artist = ctx.user.role === "artist" || ctx.user.role === "admin";
    const rows = await db
      .select({
        id: schema.waitlistEntries.id,
        conversationId: schema.waitlistEntries.conversationId,
        note: schema.waitlistEntries.note,
        status: schema.waitlistEntries.status,
        startsAt: schema.waitlistEntries.startsAt,
        durationMinutes: schema.waitlistEntries.durationMinutes,
        estimateCents: schema.waitlistEntries.estimateCents,
        depositCents: schema.waitlistEntries.depositCents,
        expiresAt: schema.waitlistEntries.expiresAt,
        sessionPlanId: schema.waitlistEntries.sessionPlanId,
        offerGroupId: schema.waitlistEntries.offerGroupId,
        offeredAt: schema.waitlistEntries.offeredAt,
        createdAt: schema.waitlistEntries.createdAt,
        serviceName: schema.waitlistEntries.serviceName,
        durationHint: schema.waitlistEntries.durationHint,
        clientId: schema.waitlistEntries.clientId,
        name: schema.users.name,
        avatar: schema.users.avatar,
        artistId: schema.waitlistEntries.artistId,
        planStatus: schema.sessionPlans.status,
      })
      .from(schema.waitlistEntries)
      .innerJoin(
        schema.users,
        eq(
          schema.users.id,
          artist
            ? schema.waitlistEntries.clientId
            : schema.waitlistEntries.artistId
        )
      )
      .leftJoin(
        schema.sessionPlans,
        eq(schema.sessionPlans.id, schema.waitlistEntries.sessionPlanId)
      )
      .where(
        eq(
          artist
            ? schema.waitlistEntries.artistId
            : schema.waitlistEntries.clientId,
          ctx.user.id
        )
      )
      .orderBy(desc(schema.waitlistEntries.id))
      .limit(100);
    // a client sees each artist by the name their pay page uses (read apart, so a second settings
    // row can never repeat an entry)
    const names = new Map<
      string,
      { businessName: string | null; displayName: string | null }
    >();
    const artistIds = Array.from(new Set(rows.map(r => r.artistId)));
    if (!artist && artistIds.length)
      for (const s of await db.query.artistSettings.findMany({
        where: inArray(schema.artistSettings.userId, artistIds),
        columns: { userId: true, businessName: true, displayName: true },
      }))
        if (!names.has(s.userId)) names.set(s.userId, s);
    const now = mysql(new Date());
    return rows.map(r =>
      waitlistRow(
        {
          ...r,
          businessName: names.get(r.artistId)?.businessName ?? null,
          displayName: names.get(r.artistId)?.displayName ?? null,
        },
        artist,
        now
      )
    );
  }),
  join: protectedProcedure
    .input(
      z.object({
        conversationId: z.number().int().positive(),
        /** Left out, a rejoin keeps the note already given. */
        note: z.string().trim().max(500).optional(),
        /** One of the artist's services, by name. Null clears it; left out keeps it. */
        serviceName: z.string().trim().min(1).max(255).nullable().optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        const conv = await requireConversationAccess(
          db,
          input.conversationId,
          ctx.user.id
        );
        if (ctx.user.id !== conv.clientId)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Clients choose whether to join the waitlist.",
          });
        await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.id, conv.artistId))
          .for("update");
        // a locking read sees the rows other joins, offers and removals committed while this one
        // waited for the artist lock; a plain read would see this transaction's earlier snapshot
        const entries = await db
          .select()
          .from(schema.waitlistEntries)
          .where(
            and(
              eq(schema.waitlistEntries.conversationId, conv.id),
              eq(schema.waitlistEntries.clientId, ctx.user.id)
            )
          )
          .for("update");
        const now = mysql(new Date());
        // a live offer stands as it was sent: the client answers it, nothing here changes it
        const offered = entries.find(
          e => e.status === "offered" && e.expiresAt && e.expiresAt > now
        );
        if (offered) return { id: offered.id, updated: false };
        // the length comes from the artist's own services, never from the client; looked up only
        // when something will be written
        let service: { name: string; durationHint: number | null } | null =
          null;
        if (input.serviceName) {
          const settings = await db.query.artistSettings.findFirst({
            where: eq(schema.artistSettings.userId, conv.artistId),
          });
          service = findWaitlistService(settings?.services, input.serviceName);
          if (!service)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "That service is not one this artist offers. Choose another, or leave it out.",
            });
        }
        const waiting = entries.find(e => e.status === "waiting");
        const details = {
          ...(input.note !== undefined ? { note: input.note } : {}),
          ...(input.serviceName !== undefined
            ? {
                serviceName: service?.name ?? null,
                durationHint: service?.durationHint ?? null,
              }
            : {}),
        };
        if (waiting) {
          if (!Object.keys(details).length)
            return { id: waiting.id, updated: false };
          const [result] = await db
            .update(schema.waitlistEntries)
            .set(details)
            .where(
              and(
                eq(schema.waitlistEntries.id, waiting.id),
                eq(schema.waitlistEntries.status, "waiting")
              )
            );
          // told saved only when the row really was still waiting
          return {
            id: waiting.id,
            updated: Number(result?.affectedRows) > 0,
          };
        }
        const [entry] = await db.insert(schema.waitlistEntries).values({
          artistId: conv.artistId,
          clientId: ctx.user.id,
          conversationId: conv.id,
          note: input.note ?? "",
          serviceName: service?.name ?? null,
          durationHint: service?.durationHint ?? null,
        });
        return { id: entry.insertId, updated: true };
      })
    ),
  /**
   * One time offered to up to 20 waiting people at once. They share an offer group: each may accept,
   * the first deposit books it, and the others go back on the waitlist. People who cannot take it now
   * (not waiting, or with an offer still open) are skipped and reported.
   */
  offerMany: protectedProcedure
    .input(
      z.object({
        ids: z
          .array(z.number().int().positive())
          .min(1)
          .max(MAX_OFFER_PEOPLE),
        ...offerTerms,
      })
    )
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        requireArtist(ctx.user);
        return sendOffer(db, ctx.user.id, input);
      })
    ),
  /**
   * One time offered to one person: offerMany with one id, refusing instead of skipping. As before
   * group offers, an offer still open that went to this person alone is replaced by the new one; an
   * offer shared with others is taken back first.
   */
  offer: protectedProcedure
    .input(z.object({ id: z.number().int().positive(), ...offerTerms }))
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        requireArtist(ctx.user);
        const { id, ...terms } = input;
        const result = await sendOffer(db, ctx.user.id, {
          ...terms,
          ids: [id],
          replaceSingle: true,
        });
        const [skip] = result.skipped;
        if (skip?.reason === "not_found")
          throw new TRPCError({ code: "FORBIDDEN" });
        if (skip)
          throw new TRPCError({
            code: "CONFLICT",
            message: SKIP_WORDS[skip.reason],
          });
        return { offered: true, offerGroupId: result.offerGroupId };
      })
    ),
  /**
   * The artist takes an offer back: one entry, or every entry of one group. Open offers go back to
   * waiting at once and the time is free; someone who has accepted is left (withdraw their quote).
   */
  withdrawOffer: protectedProcedure
    .input(
      z
        .object({
          id: z.number().int().positive().optional(),
          offerGroupId: z.string().trim().min(1).max(36).optional(),
        })
        .refine(v => (v.id === undefined) !== (v.offerGroupId === undefined), {
          message: "Name one offer or one group.",
        })
    )
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        requireArtist(ctx.user);
        return withdrawOffers(db, ctx.user.id, input);
      })
    ),
  accept: protectedProcedure.input(rowId).mutation(({ ctx, input }) =>
    withDatabaseTransaction(async db => {
      const initial = await db.query.waitlistEntries.findFirst({
        where: eq(schema.waitlistEntries.id, input.id),
      });
      if (!initial || initial.clientId !== ctx.user.id)
        throw new TRPCError({ code: "FORBIDDEN" });
      await db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.id, initial.artistId))
        .for("update");
      const [entry] = await db
        .select()
        .from(schema.waitlistEntries)
        .where(eq(schema.waitlistEntries.id, input.id))
        .for("update");
      if (entry.status === "accepted" && entry.sessionPlanId)
        return { sessionPlanId: entry.sessionPlanId };
      try {
        assertOfferAvailable(entry);
      } catch (error) {
        // a refusal, never an INTERNAL error (those are masked)
        throw new TRPCError({
          code: "CONFLICT",
          message: (error as Error).message,
        });
      }
      const startsAt = entry.startsAt!,
        end = mysql(
          new Date(
            +new Date(startsAt.replace(" ", "T") + "Z") +
              entry.durationMinutes! * 60000
          )
        );
      const clash = await firstBusyConflict(
        db,
        entry.artistId,
        new Date(startsAt.replace(" ", "T") + "Z"),
        new Date(end.replace(" ", "T") + "Z"),
        {
          kinds: WRITER_KINDS,
          excludeEntryIds: [entry.id],
          // siblings of a group offer may all accept: the first deposit wins
          excludeOfferGroupId: entry.offerGroupId,
        }
      );
      if (clash)
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "This time has since been booked. Ask your artist for another offer.",
        });
      const settings = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, entry.artistId),
      });
      if (
        !settings?.stripeConnectAccountId ||
        !(await artistCanAcceptPayments(settings))
      )
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Your artist needs to complete payment setup.",
        });
      const fees = calculateTransactionFees(
        entry.depositCents!,
        await effectivePaymentTier(settings)
      );
      const [plan] = await db.insert(schema.sessionPlans).values({
        artistId: entry.artistId,
        clientId: entry.clientId,
        conversationId: entry.conversationId,
        totalEstimateCents: entry.estimateCents!,
        depositTotalCents: entry.depositCents!,
        platformFeeCents: fees.platformFeeCents,
        // the quote holds the time until the offer would have closed, then lapses
        expiresAt: quoteExpiry(entry.expiresAt!, startsAt, new Date()),
      });
      const session = {
        sessionIndex: 1,
        startsAt: startsAt.replace(" ", "T") + "Z",
        durationMinutes: entry.durationMinutes!,
        estimateCents: entry.estimateCents!,
        depositCents: entry.depositCents!,
      };
      await db
        .insert(schema.sessionPlanItems)
        .values({ ...session, startsAt, sessionPlanId: plan.insertId });
      const [message] = await db.insert(schema.messages).values({
        conversationId: entry.conversationId,
        senderId: entry.artistId,
        messageType: "session_plan",
        content: "Cancellation slot · review and pay the deposit to confirm",
        metadata: JSON.stringify({
          type: "session_plan",
          sessionPlanId: plan.insertId,
          sessionCount: 1,
          totalEstimateCents: entry.estimateCents,
          depositTotalCents: entry.depositCents,
          sessions: [session],
        }),
      });
      await db
        .update(schema.sessionPlans)
        .set({ messageId: message.insertId })
        .where(eq(schema.sessionPlans.id, plan.insertId));
      await db
        .update(schema.waitlistEntries)
        .set({ status: "accepted", sessionPlanId: plan.insertId })
        .where(eq(schema.waitlistEntries.id, entry.id));
      return { sessionPlanId: plan.insertId };
    })
  ),
  leave: protectedProcedure.input(rowId).mutation(({ ctx, input }) =>
    withDatabaseTransaction(async db => {
      const [entry] = await db
        .select()
        .from(schema.waitlistEntries)
        .where(eq(schema.waitlistEntries.id, input.id))
        .for("update");
      if (!entry || ![entry.clientId, entry.artistId].includes(ctx.user.id))
        throw new TRPCError({ code: "FORBIDDEN" });
      if (entry.status === "accepted")
        throw new TRPCError({
          code: "CONFLICT",
          message: "Manage the proposal in your conversation.",
        });
      await db
        .update(schema.waitlistEntries)
        .set({ status: "cancelled" })
        .where(eq(schema.waitlistEntries.id, entry.id));
      return { cancelled: true };
    })
  ),
});
