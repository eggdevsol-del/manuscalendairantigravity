import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";

/** One artist as auth.listArtists sends it. */
export type ListedArtist =
  inferRouterOutputs<AppRouter>["auth"]["listArtists"][number];
/** One of the client's conversations, as conversations.list sends it. */
export type ClientConversation =
  inferRouterOutputs<AppRouter>["conversations"]["list"][number];

/** An artist to open or message: the least a list, the map and the feed all know. */
export interface ArtistRef {
  id: string;
  name: string;
  slug: string | null;
}

/** The styles an artist can be narrowed to, in the list and on the map. */
export const ARTIST_STYLES = [
  "Realism",
  "Portrait",
  "Black & Grey",
  "Colour",
  "Tāmoko",
  "Traditional",
  "Neo-Trad",
  "Geometric",
  "Watercolour",
  "Fine Line",
  "Blackwork",
  "Japanese",
  "Minimalist",
] as const;

export const artistName = (artist: {
  displayName?: string | null;
  businessName?: string | null;
  name?: string | null;
}) => artist.displayName || artist.businessName || artist.name || "Artist";

export const refOf = (artist: ListedArtist): ArtistRef => ({
  id: artist.id,
  name: artistName(artist),
  slug: artist.publicSlug,
});

/** Where the artist works, as far as they show it: their city, or the first part of a shown address. */
export const artistArea = (artist: ListedArtist) =>
  artist.city || artist.businessAddress?.split(",")[0].trim() || "";

/** Whether an artist fits what was typed (a name, a style or a place) and the style picked. */
export function matchesArtist(
  artist: ListedArtist,
  typed: string,
  style: string | null
): boolean {
  const keywords = (artist.keywords ?? "").toLowerCase();
  if (style && !keywords.includes(style.toLowerCase())) return false;
  const query = typed.trim().toLowerCase();
  return (
    !query ||
    [
      artist.name,
      artist.displayName,
      artist.businessName,
      artist.city,
      artist.businessAddress,
      keywords,
    ].some(value => (value ?? "").toLowerCase().includes(query))
  );
}

/** An artist the client already knows: they have talked, or the client saved them. */
export interface MyArtist extends ArtistRef {
  avatar: string | null;
  unread: number;
}

/** Artists the client talks to, in the order of their conversations, then the ones they only saved. */
export function myArtists(
  conversations: readonly ClientConversation[],
  favouriteIds: readonly string[],
  listed: readonly ListedArtist[]
): MyArtist[] {
  const out = new Map<string, MyArtist>();
  for (const c of conversations) {
    // conversations.list adds the slug for a client reader; its type does not carry it
    const other = c.otherUser as
      | {
          id?: string;
          name?: string | null;
          avatar?: string | null;
          publicSlug?: string | null;
        }
      | undefined;
    if (!other?.id || out.has(other.id)) continue;
    out.set(other.id, {
      id: other.id,
      name: other.name || "Artist",
      slug: other.publicSlug ?? null,
      avatar: other.avatar ?? null,
      unread: c.unreadCount,
    });
  }
  for (const id of favouriteIds) {
    const artist = listed.find(a => a.id === id);
    if (artist && !out.has(id))
      out.set(id, { ...refOf(artist), avatar: artist.avatar, unread: 0 });
  }
  return [...out.values()];
}
