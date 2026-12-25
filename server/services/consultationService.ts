import { desc, eq, and, inArray, isNull, lt, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  appointments,
  artistSettings,
  consultations,
  conversations,
  messages,
  users,
  notificationOutbox,
  InsertConsultation,
  sessionPlans,
} from "../../drizzle/schema";
import { getDb, withDatabaseTransaction } from "./core";
import { REQUESTS_PAUSED, takingRequests } from "./bookingRequestsOpen";
import { requireAdult } from "./clientAge";
import { checkRequestPhotos } from "./requestPhotos";
import { messagingBlocked } from "./safety";
import { MESSAGING_BLOCKED } from "../../shared/safety";

// ============================================================================
// Consultation operations
// ============================================================================

/**
 * Whether a client already has real history with an artist: a request or sitting between them, a quote
 * the artist made them, or a word from the artist in their thread. An empty thread is not history: any
 * client may open one (conversations.getOrCreate), so it cannot be what lets a request past a pause.
 */
async function knownToArtist(
  db: any,
  artistId: string,
  clientId: string,
  conversationId: number | undefined
): Promise<boolean> {
  const between = (
    table: typeof consultations | typeof appointments | typeof sessionPlans
  ) => and(eq(table.artistId, artistId), eq(table.clientId, clientId));
  if (
    await db.query.consultations.findFirst({
      columns: { id: true },
      where: between(consultations),
    })
  )
    return true;
  if (
    await db.query.appointments.findFirst({
      columns: { id: true },
      where: between(appointments),
    })
  )
    return true;
  if (
    await db.query.sessionPlans.findFirst({
      columns: { id: true },
      where: between(sessionPlans),
    })
  )
    return true;
  if (!conversationId) return false;
  return !!(await db.query.messages.findFirst({
    columns: { id: true },
    where: and(
      eq(messages.conversationId, conversationId),
      eq(messages.senderId, artistId)
    ),
  }));
}

/** A booking request from a signed-in client (consultations.create). */
export type NewConsultation = InsertConsultation & {
  requestId?: string;
  /** Typed date of birth, YYYY-MM-DD: read only when the account has no birthday yet. */
  birthdate?: string;
  /** Inspiration photos, sent to the thread as the client's reference grid. */
  referenceUrls?: string[];
  /** Photos of where it goes, sent as the client's placement grid. */
  placementUrls?: string[];
  /** The tattoo details as typed. Read from the description's own lines when not given. */
  details?: RequestDetails;
};

/** The facts of a request the thread's postcard shows, kept on the request message's metadata. */
export type RequestDetails = {
  size?: string | null;
  timeframe?: string | null;
  styles?: string[] | null;
  placement?: string | null;
};

/**
 * The detail lines consultations.create puts before the client's own words ("Style: …", "Placement: …",
 * "Size: …", "Timeframe: …", then "Description:"). Only those leading lines are read, never the
 * client's own text, so nothing they typed can pose as a detail.
 */
export function detailsFromDescription(description: string): RequestDetails {
  const marker = description.indexOf("\nDescription:\n");
  if (marker < 0) return {};
  const found: Record<string, string> = {};
  for (const line of description.slice(0, marker).split("\n")) {
    const match = /^(Style|Placement|Size|Timeframe): (.+)$/.exec(line.trim());
    if (match) found[match[1]] = match[2].trim();
  }
  return {
    styles: found.Style
      ? found.Style.split(",")
          .map(style => style.trim())
          .filter(Boolean)
      : null,
    placement: found.Placement ?? null,
    size: found.Size ?? null,
    timeframe: found.Timeframe ?? null,
  };
}

/** The request message's metadata: what the postcard reads, and the replay key when there is one. */
function requestMetadata(
  consultationId: number,
  requestId: string | undefined,
  details: RequestDetails
): string {
  return JSON.stringify({
    type: "booking_request",
    consultationId,
    // The replay lookup above reads this key.
    ...(requestId ? { bookingRequestId: requestId } : {}),
    size: details.size || null,
    timeframe: details.timeframe || null,
    styles: details.styles?.length ? details.styles : null,
    placement: details.placement || null,
  });
}

/** The photos a request carries, as their own messages from the client, as the public form sends them. */
const PHOTO_GRIDS = [
  ["reference_grid", "referenceUrls", "Reference Images"],
  ["placement_grid", "placementUrls", "Placement Photos"],
] as const;

export async function createConsultation(input: NewConsultation) {
  const {
    requestId,
    birthdate,
    referenceUrls = [],
    placementUrls = [],
    details,
    ...consultation
  } = input;
  return withDatabaseTransaction(async db => {
    if (
      !consultation.clientId ||
      consultation.clientId === consultation.artistId
    )
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Choose another artist to send a booking request.",
      });
    // Serialize thread creation for this artist so concurrent requests reuse one thread.
    const [artist] = await db
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(eq(users.id, consultation.artistId))
      .limit(1)
      .for("update");
    if (!artist || !["artist", "admin"].includes(artist.role))
      throw new TRPCError({
        code: "CONFLICT",
        message: "This artist is not available for booking requests.",
      });
    const conversation = await db.query.conversations.findFirst({
      where: and(
        eq(conversations.artistId, consultation.artistId),
        eq(conversations.clientId, consultation.clientId)
      ),
    });
    // A paused booking page takes no request from someone new to the artist. A client with real
    // history with them (knownToArtist) can still ask, as they can still message them.
    const settings = await db.query.artistSettings.findFirst({
      where: eq(artistSettings.userId, consultation.artistId),
    });
    if (
      !takingRequests(settings) &&
      !(await knownToArtist(
        db,
        consultation.artistId,
        consultation.clientId,
        conversation?.id
      ))
    )
      throw new TRPCError({ code: "CONFLICT", message: REQUESTS_PAUSED });
    // Every check comes before any write, so a refusal leaves no message, outbox row or birthday.
    // A block either way stops the request, as it stops any message between them.
    if (
      await messagingBlocked(db, consultation.clientId, consultation.artistId)
    )
      throw new TRPCError({ code: "FORBIDDEN", message: MESSAGING_BLOCKED });
    const [client] = await db
      .select({ birthday: users.birthday })
      .from(users)
      .where(eq(users.id, consultation.clientId))
      .limit(1);
    // 18 or over on the artist's own date, as the public form checks it.
    const dob = requireAdult({
      storedBirthday: client?.birthday,
      typed: birthdate,
      timeZone: settings?.timeZone,
    });
    // At most 10 photos in all, each from our media host or the artist's own work.
    const photos =
      referenceUrls.length || placementUrls.length
        ? await checkRequestPhotos(
            db,
            consultation.artistId,
            referenceUrls,
            placementUrls
          )
        : { referenceUrls: [], placementUrls: [] };
    if (requestId && conversation) {
      const previous = await db.query.messages.findFirst({
        where: and(
          eq(messages.conversationId, conversation.id),
          eq(messages.senderId, consultation.clientId),
          sql`case when json_valid(${messages.metadata}) then json_unquote(json_extract(${messages.metadata}, '$.bookingRequestId')) else null end = ${requestId}`
        ),
      });
      if (previous?.metadata) {
        const previousId = JSON.parse(previous.metadata).consultationId;
        const saved = await db.query.consultations.findFirst({
          where: and(
            eq(consultations.id, previousId),
            eq(consultations.clientId, consultation.clientId),
            eq(consultations.artistId, consultation.artistId)
          ),
        });
        if (saved?.conversationId) return saved;
        throw new Error(
          "The saved request could not be verified. Please contact your artist."
        );
      }
    }
    // A typed date of birth is kept only on an account that had none: a stored one is never changed.
    if (client && !client.birthday)
      await db
        .update(users)
        .set({ birthday: `${dob} 00:00:00` })
        .where(
          and(eq(users.id, consultation.clientId), isNull(users.birthday))
        );
    let conversationId = conversation?.id;
    if (!conversationId) {
      const [result] = await db.insert(conversations).values({
        artistId: consultation.artistId,
        clientId: consultation.clientId,
      });
      conversationId = Number(result.insertId);
    }
    if (!conversationId)
      throw new Error("Could not save the booking conversation.");
    const [result] = await db
      .insert(consultations)
      .values({ ...consultation, conversationId });
    const id = Number(result.insertId);
    if (!id) throw new Error("Could not save the booking request.");
    await db.insert(messages).values({
      conversationId,
      senderId: consultation.clientId,
      messageType: "text",
      metadata: requestMetadata(
        id,
        requestId,
        details ?? detailsFromDescription(consultation.description)
      ),
      content: `${consultation.subject}\n\n${consultation.description}`,
    });
    for (const [type, key, label] of PHOTO_GRIDS) {
      const images = photos[key];
      if (images.length)
        await db.insert(messages).values({
          conversationId,
          senderId: consultation.clientId,
          messageType: "system",
          content: JSON.stringify({ type, images, label }),
        });
    }
    await db
      .update(conversations)
      .set({
        pinnedConsultationId: id,
        lastMessageAt: new Date().toISOString().slice(0, 19).replace("T", " "),
      })
      .where(eq(conversations.id, conversationId));
    await db.insert(notificationOutbox).values({
      eventType: "push_message",
      status: "pending",
      payloadJson: JSON.stringify({
        targetUserId: consultation.artistId,
        title: "New booking request",
        body: "You have a new booking request",
        data: {
          consultationId: id,
          conversationId,
          url: `/chat/${conversationId}`,
        },
      }),
    });
    return { ...consultation, id, conversationId };
  });
}

export async function getConsultation(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const result = await db
    .select()
    .from(consultations)
    .where(eq(consultations.id, id));

  return result.length > 0 ? result[0] : undefined;
}

export async function getConsultationsForUser(
  userId: string,
  role: string,
  status?: string | string[]
) {
  const db = await getDb();
  if (!db) return [];

  // Trigger auto-archive (optimistic/lazy cleanup)
  // In a real prod app, this might be a cron, but here we do it on fetch for simplicity
  // wrapping in try-catch to not block the read
  try {
    await archiveOldConsultations();
  } catch (e) {
    console.error("Failed to auto-archive consultations", e);
  }

  const baseCondition =
    role === "artist"
      ? eq(consultations.artistId, userId)
      : eq(consultations.clientId, userId);

  let condition = baseCondition;

  if (status) {
    if (Array.isArray(status)) {
      // Using inArray would be better if imported, but for now specific check or use 'inArray' from drizzle-orm
      // Assuming simplified single status for now or update import
      // For simplicity, let's just support single status or handle array if we import inArray
      // To avoid import issues, let's stick to single string for now or use 'status' check
    }
    // Let's use and() to combine
    condition = and(baseCondition, eq(consultations.status, status as any))!;
  }

  return db
    .select()
    .from(consultations)
    .where(condition)
    .orderBy(desc(consultations.createdAt));
}

/** The people on a list of requests, by id, with only what the other side may see. */
export async function getConsultationPeople(ids: (string | null)[]) {
  const wanted = [...new Set(ids)].filter((id): id is string => !!id);
  const db = await getDb();
  const people =
    !db || !wanted.length
      ? []
      : await db
          .select({
            id: users.id,
            name: users.name,
            avatar: users.avatar,
            city: users.city,
            bio: users.bio,
            role: users.role,
          })
          .from(users)
          .where(inArray(users.id, wanted));
  return new Map(people.map(person => [person.id, person] as const));
}

/** The waiting requests, by id, whose conversation has had a quote from this artist since they were sent. */
export async function getQuotedSince(
  artistId: string,
  requests: {
    id: number;
    status: string | null;
    conversationId: number | null;
    createdAt: string | null;
  }[]
) {
  const waiting = requests.filter(
    r => r.status === "pending" && r.conversationId && r.createdAt
  );
  const db = await getDb();
  if (!db || !waiting.length) return new Set<number>();
  const quotes = await db
    .select({
      conversationId: sessionPlans.conversationId,
      createdAt: sessionPlans.createdAt,
      source: sessionPlans.source,
    })
    .from(sessionPlans)
    .where(
      and(
        eq(sessionPlans.artistId, artistId),
        inArray(sessionPlans.conversationId, [
          ...new Set(waiting.map(r => r.conversationId!)),
        ])
      )
    );
  return new Set(
    waiting
      .filter(r =>
        quotes.some(
          q =>
            // a time the client booked for themselves is not the artist's answer
            q.source !== "booknow" &&
            q.conversationId === r.conversationId &&
            !!q.createdAt &&
            q.createdAt >= r.createdAt!
        )
      )
      .map(r => r.id)
  );
}

export async function updateConsultation(
  id: number,
  updates: Partial<InsertConsultation>
) {
  const db = await getDb();
  if (!db) return undefined;

  await db
    .update(consultations)
    .set({
      ...updates,
      updatedAt: new Date().toISOString().slice(0, 19).replace("T", " "),
    })
    .where(eq(consultations.id, id));

  return getConsultation(id);
}

// Archive pending consultations older than 30 days
export async function archiveOldConsultations() {
  const db = await getDb();
  if (!db) return;

  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  // Format as MySQL DATETIME: YYYY-MM-DD HH:MM:SS
  const thirtyDaysAgoStr = thirtyDaysAgo
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");

  // Using sql directly or query builder if feasible,
  // but Drizzle query builder for updates with where clause on date:
  await db
    .update(consultations)
    .set({ status: "archived" })
    .where(
      and(
        eq(consultations.status, "pending"),
        lt(consultations.createdAt, thirtyDaysAgoStr)
      )
    );
}

export async function markConsultationAsViewed(conversationId: number) {
  const db = await getDb();
  if (!db) return;

  await db
    .update(consultations)
    .set({ viewed: 1 })
    .where(eq(consultations.conversationId, conversationId));
}
