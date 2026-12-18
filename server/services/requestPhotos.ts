/**
 * requestPhotos.ts: the photo rules for a booking request.
 *
 * A request carries at most 10 photos across its inspiration and placement
 * lists. Each one is either a photo stored on our own media host (uploaded
 * through the request sheet) or a piece of this artist's own work, matched
 * by the exact imageUrl or cdnUrl of one of their portfolio rows. Anything
 * else (a foreign host, another artist's work, a data: or javascript: URL)
 * is refused before anything is written.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, or } from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import * as schema from "../../drizzle/schema";
import { isOurMediaUrl } from "../lib/r2";

export const MAX_REQUEST_PHOTOS = 10;
export const REQUEST_PHOTOS_MESSAGE =
  "Add up to 10 photos from your device or this artist's work.";

type PhotoDb = Pick<MySql2Database<typeof schema>, "select">;

function refuse(): never {
  throw new TRPCError({ code: "BAD_REQUEST", message: REQUEST_PHOTOS_MESSAGE });
}

/**
 * Checks and tidies the photos of one request for one artist.
 * Duplicates are removed (within and across the two lists, first one kept),
 * then at most 10 may remain and each must be ours or the artist's own work.
 * Runs one portfolio query, and only when a URL is not on our media host.
 *
 * @throws TRPCError BAD_REQUEST with REQUEST_PHOTOS_MESSAGE
 */
export async function checkRequestPhotos(
  db: PhotoDb,
  artistId: string,
  referenceUrls: string[],
  placementUrls: string[]
): Promise<{ referenceUrls: string[]; placementUrls: string[] }> {
  if (!Array.isArray(referenceUrls) || !Array.isArray(placementUrls)) refuse();

  const seen = new Set<string>();
  const unique = (urls: string[]) => {
    const kept: string[] = [];
    for (const url of urls) {
      if (typeof url !== "string" || !url || url.length > 2048) refuse();
      if (seen.has(url)) continue;
      seen.add(url);
      kept.push(url);
    }
    return kept;
  };
  const references = unique(referenceUrls);
  const placements = unique(placementUrls);
  if (seen.size > MAX_REQUEST_PHOTOS) refuse();

  const notOurs = Array.from(seen).filter(url => !isOurMediaUrl(url));
  if (notOurs.length > 0) {
    if (!artistId) refuse();
    const rows = await db
      .select({
        imageUrl: schema.portfolios.imageUrl,
        cdnUrl: schema.portfolios.cdnUrl,
      })
      .from(schema.portfolios)
      .where(
        and(
          eq(schema.portfolios.artistId, artistId),
          or(
            inArray(schema.portfolios.imageUrl, notOurs),
            inArray(schema.portfolios.cdnUrl, notOurs)
          )
        )
      );
    const ownWork = new Set<string>();
    for (const row of rows) {
      if (row.imageUrl) ownWork.add(row.imageUrl);
      if (row.cdnUrl) ownWork.add(row.cdnUrl);
    }
    if (notOurs.some(url => !ownWork.has(url))) refuse();
  }

  return { referenceUrls: references, placementUrls: placements };
}
