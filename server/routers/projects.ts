import { designProjectName } from "../../shared/projectNames";
import { rescheduledSittingIds } from "../services/rescheduledSittings";
import { sittingFinancials } from "../services/sittingFinancials";
import {
  paymentProjectKeys,
  paymentSessions,
  briefProjectKeys,
  linkDepositRows,
  sittingPlanFees,
} from "../services/projectAttribution";
import { persistProjectName } from "../services/projectNaming";
import { withDatabaseTransaction } from "../services/core";
import { readPresentedPlans } from "../services/sessionPlanPresentation";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { and, eq, inArray, isNull, ne, or, asc, desc } from "drizzle-orm";
import { protectedProcedure, router } from "../_core/trpc";
import { getDb } from "../services/core";
import { requireConversationAccess, requireArtist } from "../services/access";
import { hasClientRelationship } from "../services/userService";
import * as schema from "../../drizzle/schema";
import { clientGlance, type ClientGlance } from "../../shared/clientGlance";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { summariseClientConversation } from "../services/conversationSummary";
import type { ConversationSummary } from "../../shared/conversationSummary";

/**
 * The newest pending payment request of a sitting that is past its 48 hours and not yet closed by
 * the hourly job: the artist sees "Link lapsed · Send a new one". Its token is left out, so nobody is
 * sent to a link that can no longer be paid.
 */
export function lapsedRequestOf(
  requests: readonly {
    id: number;
    appointmentId: number;
    amountCents: number;
    expiresAt: string | null;
  }[],
  appointmentId: number,
  now: Date
): { id: number; amountCents: number; expiresAt: string } | null {
  let newest: { id: number; amountCents: number; expiresAt: string } | null =
    null;
  for (const r of requests) {
    if (r.appointmentId !== appointmentId || !r.expiresAt) continue;
    if (new Date(r.expiresAt.replace(" ", "T") + "Z") > now) continue;
    if (!newest || r.id > newest.id)
      newest = { id: r.id, amountCents: r.amountCents, expiresAt: r.expiresAt };
  }
  return newest;
}

/** A stored database time ("YYYY-MM-DD HH:MM:SS", UTC) as an ISO instant, or null. */
function iso(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  const at = new Date(
    /([zZ]|[+-]\d\d:?\d\d)$/.test(text) ? text : `${text.replace(" ", "T")}Z`
  );
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

type TrackedRequest = {
  id: number;
  appointmentId: number;
  status: "pending" | "paid" | "expired" | "cancelled";
  amountCents: number;
  createdAt: string | null;
  lastSentAt: string | null;
  sendCount: number;
  seenAt: string | null;
  paidAt: string | null;
  expiresAt: string | null;
};

/** When a link was sent, how often, and when the client opened it: the artist's alone. */
type LinkTracking = {
  createdAt: string | null;
  lastSentAt: string | null;
  sendCount: number;
  seenAt: string | null;
};

/**
 * A sitting's pending link with, for the artist only, when it was sent, how often and when the
 * client opened it. The client caller gets the link exactly as before.
 */
export function withTracking<T extends { id: number }>(
  pending: T | null,
  tracked: readonly TrackedRequest[],
  isArtist: boolean
): (T & Partial<LinkTracking>) | null {
  if (!pending || !isArtist) return pending;
  const row = tracked.find(r => r.id === pending.id);
  return {
    ...pending,
    createdAt: iso(row?.createdAt),
    lastSentAt: iso(row?.lastSentAt ?? row?.createdAt),
    sendCount: row?.sendCount ?? 1,
    seenAt: iso(row?.seenAt),
  };
}

/**
 * The newest payment link of a sitting, whatever became of it, so the artist's tracker can say
 * "Paid" or "Lapsed" after the link is no longer pending. No token: it is only for showing.
 */
export function latestRequestOf(
  tracked: readonly TrackedRequest[],
  appointmentId: number
): {
  id: number;
  status: TrackedRequest["status"];
  amountCents: number;
  createdAt: string | null;
  lastSentAt: string | null;
  seenAt: string | null;
  paidAt: string | null;
  expiresAt: string | null;
} | null {
  let newest: TrackedRequest | null = null;
  for (const r of tracked)
    if (r.appointmentId === appointmentId && (!newest || r.id > newest.id))
      newest = r;
  if (!newest) return null;
  return {
    id: newest.id,
    status: newest.status,
    amountCents: newest.amountCents,
    createdAt: iso(newest.createdAt),
    lastSentAt: iso(newest.lastSentAt ?? newest.createdAt),
    seenAt: iso(newest.seenAt),
    paidAt: iso(newest.paidAt),
    expiresAt: iso(newest.expiresAt),
  };
}

/**
 * The address in the artist's kept-email note (written when an added or imported person's email
 * already belonged to another record), or null. Newest note first, as the notes are ordered.
 */
export function keptEmailFromNotes(
  notes: readonly { id: string; note: string }[]
): string | null {
  for (const note of notes) {
    if (!note.id.startsWith("imp_email_")) continue;
    const match = /^Email(?: from import)?: (\S+@\S+)$/.exec(note.note.trim());
    if (match) return match[1];
  }
  return null;
}

/**
 * The client card's At a glance facts (shared/clientGlance), read for one artist and one of their
 * clients. Every read is scoped to both. When the client's details are held back no message words are
 * read at all, so the strip can only give status facts.
 */
export async function readClientGlance(
  db: any,
  input: {
    artistId: string;
    clientId: string;
    conversationIds: number[];
    profileAvailable: boolean;
    sessions: {
      id: number;
      startTime: string;
      endTime?: string | null;
      status: string;
      completedAt?: string | null;
      sessionPlanId?: number | null;
      totalExpectedAmountCents?: number | null;
      totalPaidAmountCents?: number | null;
      remainingBalanceCents?: number | null;
      price?: number | null;
      amountPaid?: number | null;
      depositPaid?: number | null;
      depositAmount?: number | null;
      paymentStatus?: string | null;
    }[];
    forms: { status: string; appointmentId: number | null }[];
  },
  now: Date = new Date()
): Promise<ClientGlance> {
  const { artistId, clientId, conversationIds } = input;
  const inThread = conversationIds.length
    ? inArray(schema.messages.conversationId, conversationIds)
    : null;
  const [settings, leads, plans, links, moves, thread] = await Promise.all([
    db
      .select({ timeZone: schema.artistSettings.timeZone })
      .from(schema.artistSettings)
      .where(eq(schema.artistSettings.userId, artistId)),
    db
      .select({
        id: schema.leads.id,
        status: schema.leads.status,
        stylePreferences: schema.leads.stylePreferences,
        estimatedSize: schema.leads.estimatedSize,
        placement: schema.leads.placement,
        projectDescription: schema.leads.projectDescription,
        createdAt: schema.leads.createdAt,
      })
      .from(schema.leads)
      .where(
        and(
          eq(schema.leads.artistId, artistId),
          eq(schema.leads.clientId, clientId)
        )
      ),
    db
      .select({
        id: schema.sessionPlans.id,
        status: schema.sessionPlans.status,
        expiresAt: schema.sessionPlans.expiresAt,
        createdAt: schema.sessionPlans.createdAt,
        acceptedAt: schema.sessionPlans.acceptedAt,
        source: schema.sessionPlans.source,
      })
      .from(schema.sessionPlans)
      .where(
        and(
          eq(schema.sessionPlans.artistId, artistId),
          eq(schema.sessionPlans.clientId, clientId)
        )
      ),
    db
      .select({
        id: schema.paymentRequests.id,
        status: schema.paymentRequests.status,
        amountCents: schema.paymentRequests.amountCents,
        expiresAt: schema.paymentRequests.expiresAt,
        createdAt: schema.paymentRequests.createdAt,
        lastSentAt: schema.paymentRequests.lastSentAt,
        seenAt: schema.paymentRequests.seenAt,
      })
      .from(schema.paymentRequests)
      .where(
        and(
          eq(schema.paymentRequests.artistId, artistId),
          eq(schema.paymentRequests.clientId, clientId),
          eq(schema.paymentRequests.status, "pending")
        )
      ),
    db
      .select({
        id: schema.rescheduleRequests.id,
        appointmentId: schema.rescheduleRequests.appointmentId,
        status: schema.rescheduleRequests.status,
        initiator: schema.rescheduleRequests.initiator,
        startsAt: schema.rescheduleRequests.startsAt,
        expiresAt: schema.rescheduleRequests.expiresAt,
      })
      .from(schema.rescheduleRequests)
      .where(
        and(
          eq(schema.rescheduleRequests.artistId, artistId),
          eq(schema.rescheduleRequests.clientId, clientId),
          eq(schema.rescheduleRequests.status, "pending")
        )
      ),
    Promise.all([
      // who wrote last and when, without the words: one row, however long the thread
      inThread
        ? db
            .select({
              id: schema.messages.id,
              senderId: schema.messages.senderId,
              messageType: schema.messages.messageType,
              createdAt: schema.messages.createdAt,
            })
            .from(schema.messages)
            .where(
              and(
                inThread,
                inArray(schema.messages.senderId, [artistId, clientId]),
                ne(schema.messages.messageType, "system")
              )
            )
            .orderBy(desc(schema.messages.createdAt), desc(schema.messages.id))
            .limit(1)
        : Promise.resolve([]),
      // the words of their first text, only when their details are open to the artist
      inThread && input.profileAvailable
        ? db
            .select({ content: schema.messages.content })
            .from(schema.messages)
            .where(
              and(
                inThread,
                eq(schema.messages.senderId, clientId),
                eq(schema.messages.messageType, "text")
              )
            )
            .orderBy(asc(schema.messages.createdAt), asc(schema.messages.id))
            .limit(1)
        : Promise.resolve([]),
    ]),
  ]);
  const [lastWritten, firstText] = thread as [unknown[], unknown[]];
  type Written = {
    id: number;
    senderId: string;
    messageType: string | null;
    createdAt: string | null;
  };
  const firstClientText =
    (firstText as { content: string | null }[])[0]?.content ?? null;
  return clientGlance({
    now: now.getTime(),
    timeZone: getBusinessTimezone(settings[0]?.timeZone),
    profileAvailable: input.profileAvailable,
    artistId,
    clientId,
    leads,
    firstClientText,
    plans,
    sittings: input.sessions.map(s => {
      const money = sittingFinancials(s);
      return {
        id: s.id,
        startTime: s.startTime,
        endTime: s.endTime,
        status: s.status,
        completedAt: s.completedAt ?? null,
        sessionPlanId: s.sessionPlanId ?? null,
        paidCents: money.paidCents,
        remainingCents: money.remainingCents,
      };
    }),
    forms: input.forms,
    paymentLinks: links,
    moves,
    messages: lastWritten as Written[],
  });
}

export const projectsRouter = router({
  clientWorkspace: protectedProcedure
    .input(z.object({ clientId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      requireArtist(ctx.user);
      const db = await getDb();
      if (!db) throw new Error("Database unavailable");
      const relationships = await db
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.artistId, ctx.user.id),
            eq(schema.conversations.clientId, input.clientId)
          )
        );
      if (!relationships.length)
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This client is not in your client list.",
        });
      // A conversation row alone is not proof the client engaged with this
      // artist, so contact details need the same relationship as the profile.
      const profileAvailable = await hasClientRelationship(
        db,
        ctx.user.id,
        input.clientId
      );
      const [people, sessions, notes, forms] = await Promise.all([
        db
          .select({
            id: schema.users.id,
            name: schema.users.name,
            email: schema.users.email,
            phone: schema.users.phone,
            avatar: schema.users.avatar,
            birthday: schema.users.birthday,
          })
          .from(schema.users)
          .where(eq(schema.users.id, input.clientId)),
        db
          .select({
            id: schema.appointments.id,
            title: schema.appointments.title,
            projectName: schema.appointments.projectName,
            startTime: schema.appointments.startTime,
            endTime: schema.appointments.endTime,
            timeZone: schema.appointments.timeZone,
            status: schema.appointments.status,
            conversationId: schema.appointments.conversationId,
            totalPaidAmountCents: schema.appointments.totalPaidAmountCents,
            amountPaid: schema.appointments.amountPaid,
            depositPaid: schema.appointments.depositPaid,
            depositAmount: schema.appointments.depositAmount,
            // for the At a glance strip only: what is still owed, and when it was finished
            totalExpectedAmountCents:
              schema.appointments.totalExpectedAmountCents,
            remainingBalanceCents: schema.appointments.remainingBalanceCents,
            price: schema.appointments.price,
            paymentStatus: schema.appointments.paymentStatus,
            completedAt: schema.appointments.completedAt,
            sessionPlanId: schema.appointments.sessionPlanId,
          })
          .from(schema.appointments)
          .where(
            and(
              eq(schema.appointments.artistId, ctx.user.id),
              eq(schema.appointments.clientId, input.clientId)
            )
          )
          .orderBy(desc(schema.appointments.startTime)),
        db
          .select()
          .from(schema.clientNotes)
          .where(
            and(
              eq(schema.clientNotes.artistId, ctx.user.id),
              eq(schema.clientNotes.clientId, input.clientId)
            )
          )
          .orderBy(desc(schema.clientNotes.createdAt)),
        db
          .select({
            id: schema.consentForms.id,
            title: schema.consentForms.title,
            status: schema.consentForms.status,
            appointmentId: schema.consentForms.appointmentId,
          })
          .from(schema.consentForms)
          .where(
            and(
              eq(schema.consentForms.artistId, ctx.user.id),
              eq(schema.consentForms.clientId, input.clientId)
            )
          ),
      ]);
      // The artist's own tags on this client. They can be health facts, so
      // they are read for this artist only and never sent to the client.
      let tags: string[] = [];
      try {
        const tagRows: { tag: string }[] = await db
          .select({ tag: schema.clientTags.tag })
          .from(schema.clientTags)
          .where(
            and(
              eq(schema.clientTags.artistId, ctx.user.id),
              eq(schema.clientTags.clientId, input.clientId)
            )
          );
        tags = tagRows.map(row => row.tag).sort((a, b) => a.localeCompare(b));
      } catch (error) {
        console.error("[clientWorkspace] Client tags not read:", error);
      }
      // At a glance: where things stand, from this artist's own records with this client only.
      // Read-only; if it cannot be read the card still shows, without it.
      let glance: ClientGlance | null = null;
      try {
        glance = await readClientGlance(db, {
          artistId: ctx.user.id,
          clientId: input.clientId,
          conversationIds: relationships.map(r => r.id),
          profileAvailable,
          sessions,
          forms,
        });
      } catch (error) {
        console.error("[clientWorkspace] At a glance not read:", error);
      }
      const client =
        people[0] && !profileAvailable
          ? { ...people[0], email: null, phone: null, birthday: null }
          : people[0];
      return {
        client,
        profileAvailable,
        tags,
        /**
         * The email to show on the card: the record's own, else the address
         * the artist typed when adding them, kept in their own note because
         * the record could not carry it.
         */
        keptEmail: client?.email || keptEmailFromNotes(notes),
        conversationId: relationships[0].id,
        sessions: sessions.map(
          ({
            totalPaidAmountCents,
            amountPaid,
            depositPaid,
            depositAmount,
            totalExpectedAmountCents: _expected,
            remainingBalanceCents: _remaining,
            price: _price,
            paymentStatus: _paymentStatus,
            completedAt: _completedAt,
            sessionPlanId: _sessionPlanId,
            ...session
          }) => ({
            ...session,
            paidCents: sittingFinancials({
              totalPaidAmountCents,
              amountPaid,
              depositPaid,
              depositAmount,
            }).paidCents,
          })
        ),
        notes,
        forms,
        /** The At a glance strip: stored facts only. Null when it could not be read. */
        glance,
      };
    }),
  /**
   * The At a glance strip's AI summary of this artist's conversation with one of their clients,
   * read apart from clientWorkspace so the card never waits for it. Scoped as clientWorkspace: the
   * client must be in the artist's list, and every read is this artist's with this client. When their
   * details are held back nothing is read or sent to the AI. Null whenever there is no summary.
   */
  clientConversationSummary: protectedProcedure
    .input(z.object({ clientId: z.string().min(1) }))
    .query(async ({ ctx, input }): Promise<ConversationSummary | null> => {
      requireArtist(ctx.user);
      const db = await getDb();
      if (!db) throw new Error("Database unavailable");
      const relationships = await db
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.artistId, ctx.user.id),
            eq(schema.conversations.clientId, input.clientId)
          )
        );
      if (!relationships.length)
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This client is not in your client list.",
        });
      const profileAvailable = await hasClientRelationship(
        db,
        ctx.user.id,
        input.clientId
      );
      if (!profileAvailable) return null;
      try {
        const [person] = await db
          .select({ name: schema.users.name })
          .from(schema.users)
          .where(eq(schema.users.id, input.clientId));
        const firstName = person?.name?.trim().split(/\s+/)[0] || null;
        return await summariseClientConversation(db, {
          artistId: ctx.user.id,
          clientId: input.clientId,
          conversationIds: relationships.map(r => r.id),
          firstName,
        });
      } catch (error) {
        // never the message words: only that it could not be read
        console.error(
          "[clientConversationSummary] Not read:",
          error instanceof Error ? error.name : "error"
        );
        return null;
      }
    }),
  nameProject: protectedProcedure
    .input(
      z.object({
        conversationId: z.number().int().positive(),
        sessionPlanId: z.number().int().positive(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database unavailable");
      await requireConversationAccess(db, input.conversationId, ctx.user.id);
      const plan = await db.query.sessionPlans.findFirst({
        where: and(
          eq(schema.sessionPlans.id, input.sessionPlanId),
          eq(schema.sessionPlans.conversationId, input.conversationId)
        ),
      });
      if (!plan) throw new TRPCError({ code: "NOT_FOUND" });
      // Compatibility for older clients: reads never invoke AI or expose repair errors.
      return { projectName: plan.projectName || "Tattoo project" };
    }),
  setProjectName: protectedProcedure
    .input(
      z.object({
        sessionPlanId: z.number().int().positive(),
        name: z
          .string()
          .trim()
          .min(1)
          .max(60)
          .regex(/^[^\r\n]+$/),
      })
    )
    .mutation(async ({ ctx, input }) => {
      requireArtist(ctx.user);
      return withDatabaseTransaction(async db => {
        const [plan] = await db
          .select()
          .from(schema.sessionPlans)
          .where(
            and(
              eq(schema.sessionPlans.id, input.sessionPlanId),
              eq(schema.sessionPlans.artistId, ctx.user.id)
            )
          )
          .limit(1)
          .for("update");
        if (!plan) throw new TRPCError({ code: "NOT_FOUND" });
        await persistProjectName(db, plan, input.name);
        return { projectName: input.name };
      });
    }),
  summary: protectedProcedure
    .input(z.object({ conversationId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database unavailable");
      const conversation = await requireConversationAccess(
        db,
        input.conversationId,
        ctx.user.id
      );
      const [sessions, plans, people, settings, leads] = await Promise.all([
        db
          .select({
            id: schema.appointments.id,
            timeZone: schema.appointments.timeZone,
            description: schema.appointments.description,
            title: schema.appointments.title,
            projectName: schema.appointments.projectName,
            startsAt: schema.appointments.startTime,
            endsAt: schema.appointments.endTime,
            status: schema.appointments.status,
            sessionPlanId: schema.appointments.sessionPlanId,
            sessionIndex: schema.appointments.sessionIndex,
            sessionTotal: schema.appointments.sessionTotal,
            price: schema.appointments.price,
            expected: schema.appointments.totalExpectedAmountCents,
            paid: schema.appointments.totalPaidAmountCents,
            amountPaid: schema.appointments.amountPaid,
            depositPaid: schema.appointments.depositPaid,
            depositAmount: schema.appointments.depositAmount,
            remaining: schema.appointments.remainingBalanceCents,
            paymentStatus: schema.appointments.paymentStatus,
            depositPaymentId: schema.appointments.depositPaymentId,
            balancePaymentId: schema.appointments.balancePaymentId,
          })
          .from(schema.appointments)
          .where(eq(schema.appointments.conversationId, input.conversationId))
          .orderBy(asc(schema.appointments.startTime)),
        db
          .select()
          .from(schema.sessionPlans)
          .where(eq(schema.sessionPlans.conversationId, input.conversationId)),
        db
          .select({
            id: schema.users.id,
            name: schema.users.name,
            avatar: schema.users.avatar,
          })
          .from(schema.users)
          .where(
            inArray(schema.users.id, [
              conversation.artistId,
              conversation.clientId!,
            ])
          ),
        db.query.artistSettings.findFirst({
          where: eq(schema.artistSettings.userId, conversation.artistId),
        }),
        db
          .select({
            paymentId: schema.leads.stripeCheckoutSessionId,
            id: schema.leads.id,
            description: schema.leads.projectDescription,
            placement: schema.leads.placement,
            references: schema.leads.referenceImages,
          })
          .from(schema.leads)
          .where(eq(schema.leads.conversationId, input.conversationId)),
      ]);
      const detailedPlans = plans.length
        ? await db.query.sessionPlans.findMany({
            where: inArray(
              schema.sessionPlans.id,
              plans.map(p => p.id)
            ),
            with: { items: true, message: true },
          })
        : [];
      const presentedPlans = await readPresentedPlans(db, detailedPlans);
      const ids = sessions.map(s => s.id);
      const rescheduled = await rescheduledSittingIds(db, ids);
      const paymentIds = [
        ...new Set(
          [
            ...sessions.flatMap(s => [s.depositPaymentId, s.balancePaymentId]),
            ...plans.map(p => p.stripeSessionId),
            ...leads.map(l => l.paymentId),
          ].filter((id): id is string => !!id)
        ),
      ];
      const links = [
        ...(ids.length ? [inArray(schema.paymentLedger.bookingId, ids)] : []),
        ...(paymentIds.length
          ? [inArray(schema.paymentLedger.stripePaymentId, paymentIds)]
          : []),
      ];
      // Send/Seen tracking is the artist's alone: the client reading the same thread never gets it.
      const isArtist = ctx.user.id === conversation.artistId;
      const [history, forms, requests, tracked, unlinked] = await Promise.all([
        links.length
          ? db
              .select({
                id: schema.paymentLedger.id,
                bookingId: schema.paymentLedger.bookingId,
                stripePaymentId: schema.paymentLedger.stripePaymentId,
                type: schema.paymentLedger.transactionType,
                amountCents: schema.paymentLedger.amountCents,
                platformFeeCents: schema.paymentLedger.platformFeeCents,
                artistFeeCents: schema.paymentLedger.artistFeeCents,
                metadata: schema.paymentLedger.metadata,
                method: schema.paymentLedger.paymentMethod,
                createdAt: schema.paymentLedger.createdAt,
              })
              .from(schema.paymentLedger)
              .where(
                and(
                  eq(schema.paymentLedger.artistId, conversation.artistId),
                  inArray(schema.paymentLedger.transactionType, [
                    "deposit",
                    "balance",
                    "refund",
                  ]),
                  or(...links)
                )
              )
              .orderBy(
                asc(schema.paymentLedger.createdAt),
                asc(schema.paymentLedger.id)
              )
          : [],
        ids.length
          ? db
              .select({
                id: schema.consentForms.id,
                appointmentId: schema.consentForms.appointmentId,
                title: schema.consentForms.title,
                status: schema.consentForms.status,
              })
              .from(schema.consentForms)
              .where(inArray(schema.consentForms.appointmentId, ids))
          : [],
        ids.length
          ? db
              .select({
                id: schema.paymentRequests.id,
                token: schema.paymentRequests.token,
                appointmentId: schema.paymentRequests.appointmentId,
                amountCents: schema.paymentRequests.amountCents,
                expiresAt: schema.paymentRequests.expiresAt,
              })
              .from(schema.paymentRequests)
              .where(
                and(
                  inArray(schema.paymentRequests.appointmentId, ids),
                  eq(schema.paymentRequests.status, "pending")
                )
              )
          : [],
        isArtist && ids.length
          ? db
              .select({
                id: schema.paymentRequests.id,
                appointmentId: schema.paymentRequests.appointmentId,
                status: schema.paymentRequests.status,
                amountCents: schema.paymentRequests.amountCents,
                createdAt: schema.paymentRequests.createdAt,
                lastSentAt: schema.paymentRequests.lastSentAt,
                sendCount: schema.paymentRequests.sendCount,
                seenAt: schema.paymentRequests.seenAt,
                paidAt: schema.paymentRequests.paidAt,
                expiresAt: schema.paymentRequests.expiresAt,
              })
              .from(schema.paymentRequests)
              .where(inArray(schema.paymentRequests.appointmentId, ids))
          : [],
        // deposits paid on an older quote or a deposit link are linked to no sitting, and the request
        // names only the last one: read for the plan fees, never added to the history
        isArtist && ids.length && conversation.clientId
          ? db
              .select({
                id: schema.paymentLedger.id,
                bookingId: schema.paymentLedger.bookingId,
                stripePaymentId: schema.paymentLedger.stripePaymentId,
                type: schema.paymentLedger.transactionType,
                artistFeeCents: schema.paymentLedger.artistFeeCents,
                metadata: schema.paymentLedger.metadata,
              })
              .from(schema.paymentLedger)
              .where(
                and(
                  eq(schema.paymentLedger.artistId, conversation.artistId),
                  eq(schema.paymentLedger.clientId, conversation.clientId),
                  isNull(schema.paymentLedger.bookingId),
                  inArray(schema.paymentLedger.transactionType, [
                    "deposit",
                    "refund",
                  ])
                )
              )
          : [],
      ]);
      const planFees = sittingPlanFees(
        [
          ...history,
          ...linkDepositRows(unlinked, conversation.id).filter(
            r => !history.some(h => h.id === r.id)
          ),
        ],
        sessions
      );
      return {
        conversationId: conversation.id,
        artist: people.find(p => p.id === conversation.artistId),
        client: people.find(p => p.id === conversation.clientId),
        location: settings?.businessAddress || null,
        // the clock every time in this conversation is said on, for whoever is reading
        artistTimeZone: getBusinessTimezone(settings?.timeZone),
        sessions: sessions.map(
          ({
            depositPaymentId,
            balancePaymentId,
            price,
            expected,
            paid,
            amountPaid,
            depositPaid,
            depositAmount,
            remaining,
            ...s
          }) => ({
            ...s,
            projectName:
              presentedPlans.find(p => p.id === s.sessionPlanId)?.projectName ||
              designProjectName(s.projectName),
            pendingRequest: withTracking(
              requests.find(
                r =>
                  r.appointmentId === s.id &&
                  (!r.expiresAt ||
                    new Date(r.expiresAt.replace(" ", "T") + "Z") > new Date())
              ) || null,
              tracked,
              isArtist
            ),
            ...(isArtist
              ? {
                  latestRequest: latestRequestOf(tracked, s.id),
                  // the plan fee taken on what was paid for this sitting: what they keep is the rest.
                  // Left out when a fee cannot be placed, and the screen works it out from their plan
                  planFeeCents: planFees.untraced
                    ? undefined
                    : planFees.fees.get(s.id) || 0,
                }
              : {}),
            // the newest link past its 48 hours and not yet closed: the artist sees "Link lapsed",
            // nobody is sent to it, and its token never leaves the server
            lapsedRequest: lapsedRequestOf(requests, s.id, new Date()),
            rescheduled: rescheduled.has(s.id),
            startsAt: s.startsAt.replace(" ", "T") + "Z",
            endsAt: s.endsAt.replace(" ", "T") + "Z",
            ...sittingFinancials({
              totalExpectedAmountCents: expected,
              totalPaidAmountCents: paid,
              remainingBalanceCents: remaining,
              price,
              amountPaid,
              depositPaid,
              depositAmount,
              paymentStatus: s.paymentStatus,
            }),
          })
        ),
        plans: presentedPlans.map(p => ({
          id: p.id,
          status: p.status,
          requiresDeposit: p.requiresDeposit,
          depositRecorded: p.depositRecorded,
          paymentState: p.paymentState,
          projectName: p.projectName,
          estimateCents: p.totalEstimateCents,
          depositCents: p.depositTotalCents,
          createdAt: p.createdAt,
        })),
        // the plan fee and the ledger's notes are the artist's own: neither leaves with the history
        history: history.map(
          ({ stripePaymentId, artistFeeCents, metadata, ...entry }) => ({
            ...entry,
            sittingIds: paymentSessions(
              { ...entry, stripePaymentId },
              sessions
            ).map(s => s.id),
            projectKeys: paymentProjectKeys(
              { ...entry, stripePaymentId },
              sessions,
              plans
            ),
          })
        ),
        forms,
        briefs: leads.map(({ paymentId, references, ...lead }) => {
          let images: string[] = [];
          try {
            const parsed = JSON.parse(references || "[]");
            if (Array.isArray(parsed))
              images = parsed.filter(
                (url): url is string =>
                  typeof url === "string" && /^https?:\/\//.test(url)
              );
          } catch {}
          const projectKeys = briefProjectKeys(
            { ...lead, paymentId },
            detailedPlans
          );
          return { ...lead, images, projectKeys };
        }),
      };
    }),
});
