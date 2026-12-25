import { useEffect, useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import {
  AvatarOrb,
  Button,
  Card,
  Chips,
  SectionLabel,
  StatusLine,
  TextField,
} from "@/app-v3/flow";
import { useFavourites } from "@/features/client-profile/useFavourites";
import { ArtistCard } from "./ArtistCard";
import { DiscoverState } from "./DiscoverState";
import {
  ARTIST_STYLES,
  matchesArtist,
  myArtists,
  refOf,
  type ArtistRef,
} from "./artistList";
import { useArtistChat } from "./useArtistChat";

type Sort = "all" | "distance" | "popularity";
export interface Place {
  lat: number;
  lng: number;
}

/**
 * Find artists, the search side of Discover: the artists you know, then everyone, by name, style,
 * place, distance or how booked they are. Every card opens the artist's own page.
 */
export function ArtistSearch({
  onOpenArtist,
  onOpenMap,
}: {
  onOpenArtist: (artist: ArtistRef) => void;
  /** Given where the reader is, when they have shared it here. */
  onOpenMap: (place: Place | null) => void;
}) {
  const { openChat, opening } = useArtistChat();
  const { favouriteIds, isFavourited, toggleFavourite } = useFavourites();
  const [typed, setTyped] = useState("");
  const [style, setStyle] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("all");
  const [place, setPlace] = useState<Place | null>(null);
  const [noPlace, setNoPlace] = useState(false);

  // near me: asked for only when it is picked
  useEffect(() => {
    if (sort !== "distance" || place) return;
    let current = true;
    const fail = () => {
      if (!current) return;
      setNoPlace(true);
      setSort("all");
    };
    if (!navigator.geolocation) {
      fail();
      return;
    }
    navigator.geolocation.getCurrentPosition(
      position => {
        if (current)
          setPlace({
            lat: position.coords.latitude,
            lng: position.coords.longitude,
          });
      },
      fail,
      // Approximate is enough to sort by distance, and all the apps ask for.
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 }
    );
    return () => {
      current = false;
    };
  }, [sort, place]);

  const artists = trpc.auth.listArtists.useQuery(
    { lat: place?.lat, lng: place?.lng, sortBy: sort },
    // the list stays up while a new order loads
    { staleTime: 30_000, placeholderData: previous => previous }
  );
  const conversations = trpc.conversations.list.useQuery(undefined, {
    staleTime: 30_000,
  });
  const listed = artists.data ?? [];
  const found = useMemo(
    () => (artists.data ?? []).filter(a => matchesArtist(a, typed, style)),
    [artists.data, typed, style]
  );
  const known = useMemo(
    () => myArtists(conversations.data ?? [], favouriteIds, artists.data ?? []),
    [conversations.data, favouriteIds, artists.data]
  );
  const narrowed = !!typed.trim() || !!style;
  const mapped = listed.filter(a => a.lat && a.lng).length;
  const waiting = sort === "distance" && !place;

  return (
    <div className="tf-root dc-find">
      <TextField
        label="Search artists"
        hideLabel
        type="search"
        enterKeyHint="search"
        placeholder="Name, style or suburb"
        value={typed}
        onChange={setTyped}
      />
      <Chips
        scroll
        label="Styles"
        options={ARTIST_STYLES}
        value={style as (typeof ARTIST_STYLES)[number] | null}
        onChange={setStyle}
        allowNone
      />
      <div className="tf-line tf-line--between">
        <Chips<Sort>
          label="Order"
          options={[
            { value: "all", label: "All" },
            { value: "distance", label: "Near me" },
            { value: "popularity", label: "Popular" },
          ]}
          value={sort}
          onChange={next => {
            setNoPlace(false);
            setSort(next ?? "all");
          }}
        />
        <Button small icon="pin" onClick={() => onOpenMap(place)}>
          Map
        </Button>
      </div>
      {waiting ? (
        <p className="tf-sub" role="status">
          Finding where you are…
        </p>
      ) : null}
      {noPlace ? (
        <div role="alert">
          <StatusLine tone="attention">
            Your location isn’t available, so nearest first is off
          </StatusLine>
        </div>
      ) : null}

      {!narrowed && conversations.error ? (
        <DiscoverState
          failed="Couldn’t load your artists"
          onRetry={() => void conversations.refetch()}
        />
      ) : null}
      {!narrowed && known.length ? (
        <section className="tf-stack" aria-labelledby="dc-mine">
          <SectionLabel id="dc-mine">My artists</SectionLabel>
          <ul className="tf-hscroll dc-mine">
            {known.map(artist => (
              <li key={artist.id}>
                <Card tight className="dc-known">
                  <button
                    type="button"
                    className="dc-known-open"
                    aria-label={`Open ${artist.name}’s page`}
                    onClick={() =>
                      onOpenArtist({
                        id: artist.id,
                        name: artist.name,
                        slug: artist.slug,
                      })
                    }
                  >
                    <AvatarOrb
                      name={artist.name}
                      src={artist.avatar}
                      size={56}
                    />
                    <span className="tf-clip dc-known-name">{artist.name}</span>
                  </button>
                  <Button
                    small
                    kind={artist.unread ? "primary" : undefined}
                    aria-label={
                      artist.unread
                        ? `Message ${artist.name}, ${artist.unread} new`
                        : `Message ${artist.name}`
                    }
                    disabled={opening === artist.id}
                    onClick={() => void openChat(artist.id)}
                  >
                    {opening === artist.id
                      ? "Opening…"
                      : artist.unread
                        ? `${artist.unread} new`
                        : "Message"}
                  </Button>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="tf-stack" aria-labelledby="dc-all">
        <SectionLabel
          id="dc-all"
          trail={
            artists.data
              ? `${found.length} artist${found.length === 1 ? "" : "s"}${!narrowed && mapped ? `, ${mapped} on the map` : ""}`
              : undefined
          }
        >
          {narrowed ? "Matches" : "All artists"}
        </SectionLabel>
        {artists.isLoading ? (
          <DiscoverState loading="Loading artists…" />
        ) : artists.error && !artists.data ? (
          <DiscoverState
            failed="Couldn’t load artists"
            onRetry={() => void artists.refetch()}
          />
        ) : !listed.length ? (
          <DiscoverState
            title="No artists yet"
            detail="Artists show here once they finish setting up."
          />
        ) : !found.length ? (
          <DiscoverState
            title="No artists match"
            detail="Try another name, style or suburb."
          >
            <Button
              small
              onClick={() => {
                setTyped("");
                setStyle(null);
              }}
            >
              Show all artists
            </Button>
          </DiscoverState>
        ) : (
          <>
            {artists.error ? (
              <DiscoverState
                failed="Couldn’t refresh artists"
                onRetry={() => void artists.refetch()}
              />
            ) : null}
            <ul className="tf-stack dc-list">
              {found.map(artist => (
                <li key={artist.id}>
                  <ArtistCard
                    artist={artist}
                    saved={isFavourited(artist.id)}
                    opening={opening === artist.id}
                    onOpen={() => onOpenArtist(refOf(artist))}
                    onToggleSaved={() => toggleFavourite(artist.id)}
                    onMessage={() => void openChat(artist.id)}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
