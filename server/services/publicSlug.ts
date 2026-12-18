import { TRPCError } from "@trpc/server";
import { and, eq, ne } from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import { format } from "date-fns";
import * as schema from "../../drizzle/schema";
import {
  SLUG_RACE_MESSAGE,
  normalisePublicSlug,
  slugProblem,
  type SlugStatus,
} from "../../shared/publicSlug";
import { withDatabaseTransaction } from "./core";

type Database = MySql2Database<typeof schema>;
type ArtistSettingsRow = typeof schema.artistSettings.$inferSelect;

/** The words when someone else holds the name (now, or as a name they moved away from). */
export const SLUG_TAKEN_MESSAGE =
  "Someone already has that link name. Try another.";

const SLUG_REFUSALS = {
  format:
    "Use 3 to 50 letters, numbers and single hyphens for your link name, starting and ending with a letter or number.",
  reserved:
    "That link name is kept for a Tattoi page. Choose another for your link.",
} as const;

/** Whether a MySQL failure with this code or errno sits anywhere in drizzle's wrapping. */
function isMysqlError(error: unknown, code: string, errno: number): boolean {
  let current: unknown = error;
  for (let depth = 0; current && depth < 5; depth++) {
    const e = current as { code?: unknown; errno?: unknown; cause?: unknown };
    if (e.code === code || e.errno === errno) return true;
    current = e.cause;
  }
  return false;
}

/** A MySQL duplicate-key failure, however deeply drizzle wrapped it. */
export function isDuplicateKey(error: unknown): boolean {
  return isMysqlError(error, "ER_DUP_ENTRY", 1062);
}

/** A MySQL deadlock: InnoDB rolled the whole transaction back, so running it again is safe. */
export function isDeadlock(error: unknown): boolean {
  return isMysqlError(error, "ER_LOCK_DEADLOCK", 1213);
}

/**
 * Run a whole link-name transaction, and once more if InnoDB picked it as a deadlock victim (two
 * first saves at once can meet on the same index gap). A second deadlock is told as the calm race
 * refusal instead of the masked server error. Wrap the outermost transaction: a deadlock has already
 * rolled back everything in it, so a retry inside a joined transaction would run on a dead one.
 */
export async function retryOnDeadlock<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isDeadlock(error)) throw error;
  }
  try {
    return await work();
  } catch (error) {
    if (isDeadlock(error))
      throw new TRPCError({ code: "CONFLICT", message: SLUG_RACE_MESSAGE });
    throw error;
  }
}

/**
 * Whether a link name can be taken, and why not. The caller's own current name reads "own" whatever
 * rules came after it was saved; a name another artist holds now, or moved away from, is "taken".
 */
export async function slugStatus(
  db: Database,
  rawSlug: string,
  userId?: string | null
): Promise<SlugStatus> {
  const slug = normalisePublicSlug(rawSlug);
  const [current] = await db
    .select({ userId: schema.artistSettings.userId })
    .from(schema.artistSettings)
    .where(eq(schema.artistSettings.publicSlug, slug))
    .limit(1);
  if (current && userId && current.userId === userId)
    return { available: true, reason: "own" };
  const problem = slugProblem(slug);
  if (problem) return { available: false, reason: problem };
  if (current) return { available: false, reason: "taken" };
  const [retired] = await db
    .select({ userId: schema.artistSlugHistory.userId })
    .from(schema.artistSlugHistory)
    .where(eq(schema.artistSlugHistory.slug, slug))
    .limit(1);
  if (retired && retired.userId !== userId)
    return { available: false, reason: "taken" };
  return { available: true };
}

/**
 * Give the artist this link name. Runs in one transaction under the artist's settings row lock:
 * - the same name (in any case) changes nothing, so a name saved before today's rules stays valid;
 * - a new name must pass the format and reserved-word rules and be nobody else's, now or before;
 * - the old name is kept for the artist in artist_slug_history, so their old links still reach them;
 * - a name another artist took in the same moment is refused by the unique index, as CONFLICT.
 * An artist with no settings row yet gets one (the JSON columns start empty, as everywhere else).
 * Callers run their outermost transaction through retryOnDeadlock.
 */
export async function claimSlug(
  userId: string,
  rawSlug: string
): Promise<{ publicSlug: string; changed: boolean }> {
  const slug = normalisePublicSlug(rawSlug);
  try {
    return await withDatabaseTransaction(async db => {
      let [row] = await db
        .select({
          id: schema.artistSettings.id,
          publicSlug: schema.artistSettings.publicSlug,
        })
        .from(schema.artistSettings)
        .where(eq(schema.artistSettings.userId, userId))
        .limit(1)
        .for("update");
      if (!row) {
        // no settings row to lock yet: the artist's own users row keeps two first saves apart
        await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.id, userId))
          .limit(1)
          .for("update");
        [row] = await db
          .select({
            id: schema.artistSettings.id,
            publicSlug: schema.artistSettings.publicSlug,
          })
          .from(schema.artistSettings)
          .where(eq(schema.artistSettings.userId, userId))
          .limit(1)
          .for("update");
      }
      const before = row?.publicSlug ?? null;
      if (before !== null && normalisePublicSlug(before) === slug)
        return { publicSlug: before, changed: false };

      const problem = slugProblem(slug);
      if (problem)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: SLUG_REFUSALS[problem],
        });
      const [holder] = await db
        .select({ userId: schema.artistSettings.userId })
        .from(schema.artistSettings)
        .where(
          and(
            eq(schema.artistSettings.publicSlug, slug),
            ne(schema.artistSettings.userId, userId)
          )
        )
        .limit(1);
      // A plain read, on purpose: a locking read of a name nobody retired takes a gap lock that two
      // artists renaming at once would share, and their history inserts would then deadlock. The
      // snapshot is enough: an artist retiring this name in the same moment either still holds it
      // (holder above) or has committed the history row, and the unique keys catch the rest.
      const [retired] = await db
        .select({ userId: schema.artistSlugHistory.userId })
        .from(schema.artistSlugHistory)
        .where(eq(schema.artistSlugHistory.slug, slug))
        .limit(1);
      if (holder || (retired && retired.userId !== userId))
        throw new TRPCError({ code: "CONFLICT", message: SLUG_TAKEN_MESSAGE });

      const now = format(new Date(), "yyyy-MM-dd HH:mm:ss");
      if (before) {
        const old = normalisePublicSlug(before);
        await db
          .insert(schema.artistSlugHistory)
          .values({ slug: old, userId, retiredAt: now })
          .onDuplicateKeyUpdate({ set: { userId, retiredAt: now } });
      }
      // taking back a name moved away from earlier: it is current again, not retired
      if (retired)
        await db
          .delete(schema.artistSlugHistory)
          .where(
            and(
              eq(schema.artistSlugHistory.slug, slug),
              eq(schema.artistSlugHistory.userId, userId)
            )
          );
      if (row)
        await db
          .update(schema.artistSettings)
          .set({ publicSlug: slug, updatedAt: now })
          .where(eq(schema.artistSettings.id, row.id));
      else
        await db.insert(schema.artistSettings).values({
          userId,
          workSchedule: "{}",
          services: "[]",
          publicSlug: slug,
          createdAt: now,
          updatedAt: now,
        });
      return { publicSlug: slug, changed: true };
    });
  } catch (error) {
    if (isDuplicateKey(error))
      throw new TRPCError({ code: "CONFLICT", message: SLUG_RACE_MESSAGE });
    throw error;
  }
}

/**
 * The artist a public link name belongs to: the artist who holds it now, or, for a name an artist moved
 * away from, that artist, with `movedTo` naming their current link. A moved artist who has no link
 * any more is not found, so an old link never opens a page the artist took down.
 */
export async function findArtistBySlug(
  db: Database,
  rawSlug: string
): Promise<{ settings: ArtistSettingsRow; movedTo: string | null } | null> {
  const slug = normalisePublicSlug(rawSlug);
  if (!slug) return null;
  const current = await db.query.artistSettings.findFirst({
    where: eq(schema.artistSettings.publicSlug, slug),
  });
  if (current) return { settings: current, movedTo: null };
  const [retired] = await db
    .select({ userId: schema.artistSlugHistory.userId })
    .from(schema.artistSlugHistory)
    .where(eq(schema.artistSlugHistory.slug, slug))
    .limit(1);
  if (!retired) return null;
  const owner = await db.query.artistSettings.findFirst({
    where: eq(schema.artistSettings.userId, retired.userId),
  });
  if (!owner?.publicSlug) return null;
  return { settings: owner, movedTo: owner.publicSlug };
}
