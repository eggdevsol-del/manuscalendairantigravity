/**
 * ArtistMapOverlay: the artist map, laid over Discover.
 *
 * The map underneath can be any colour, so everything drawn on it (the bar, the search box, the styles,
 * the key and the artist's card) sits on the solid sheet colour of the wallpaper, never a see-through one.
 * A pin opens a card, and the card opens the artist's own page. "Search this area" keeps the list to
 * what the map shows.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, TileLayer, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { AnimatePresence, motion } from "framer-motion";
import { trpc } from "@/lib/trpc";
import {
  Button,
  Chips,
  IconButton,
  StatusLine,
  TextField,
} from "@/app-v3/flow";
import { ArtistCard } from "@/features/client-home/ArtistCard";
import {
  ARTIST_STYLES,
  artistName,
  matchesArtist,
  refOf,
  type ArtistRef,
  type ListedArtist,
} from "@/features/client-home/artistList";
import { useArtistChat } from "@/features/client-home/useArtistChat";
import { useOverlayFocus } from "@/features/client-home/useOverlayFocus";
import { useFavourites } from "@/features/client-profile/useFavourites";
import "./artistMap.css";

// ── Leaflet default icon fix ─────────────────────────────────
delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});

// ── Avatar marker factory ────────────────────────────────────
function createArtistMarker(
  avatarUrl: string | null,
  name: string,
  isMyArtist: boolean
) {
  const initial = (name || "?").charAt(0).toUpperCase();
  const ring = isMyArtist ? "var(--tf-accent)" : "var(--paid)";
  const marker = document.createElement("div");
  Object.assign(marker.style, {
    width: "44px",
    height: "52px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
  });
  const avatar = document.createElement("div");
  Object.assign(avatar.style, {
    width: "44px",
    height: "44px",
    borderRadius: "50%",
    border: `3px solid ${ring}`,
    boxShadow: "0 2px 10px rgba(0,0,0,0.2)",
    overflow: "hidden",
    background: "rgb(var(--sheet-rgb))",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  });
  if (avatarUrl) {
    const image = document.createElement("img");
    image.src = avatarUrl;
    image.alt = "";
    Object.assign(image.style, {
      width: "100%",
      height: "100%",
      objectFit: "cover",
    });
    avatar.append(image);
  } else {
    const label = document.createElement("span");
    label.textContent = initial;
    Object.assign(label.style, {
      color: "var(--ink)",
      fontSize: "18px",
      fontWeight: "700",
    });
    avatar.append(label);
  }
  const tip = document.createElement("div");
  Object.assign(tip.style, {
    width: "0",
    height: "0",
    borderLeft: "6px solid transparent",
    borderRight: "6px solid transparent",
    borderTop: `8px solid ${ring}`,
  });
  marker.append(avatar, tip);

  return L.divIcon({
    html: marker,
    className: "",
    iconSize: [44, 52],
    iconAnchor: [22, 52],
    popupAnchor: [0, -55],
  });
}

// ── Map event hook — fires after user pans/zooms ─────────────
function MapEventTracker({
  onMoved,
}: {
  onMoved: (b: L.LatLngBounds) => void;
}) {
  const isFirst = useRef(true);
  useMapEvents({
    moveend(e) {
      if (isFirst.current) {
        isFirst.current = false;
        return;
      }
      onMoved(e.target.getBounds());
    },
    zoomend(e) {
      onMoved(e.target.getBounds());
    },
  });
  return null;
}

// ── Imperative marker renderer ───────────────────────────────
function ArtistPins({
  artists,
  myArtistIds,
  onPinClick,
}: {
  artists: ListedArtist[];
  myArtistIds: Set<string>;
  onPinClick: (artist: ListedArtist) => void;
}) {
  const map = useMap();
  const markersRef = useRef<L.Marker[]>([]);

  useEffect(() => {
    // Clear previous
    markersRef.current.forEach(m => m.remove());
    markersRef.current = [];

    artists.forEach(artist => {
      const lat = Number(artist.lat ?? NaN);
      const lng = Number(artist.lng ?? NaN);
      if (isNaN(lat) || isNaN(lng)) return;

      const isMyArtist = myArtistIds.has(artist.id);
      const icon = createArtistMarker(
        artist.avatar,
        artistName(artist),
        isMyArtist
      );
      const marker = L.marker([lat, lng], {
        icon,
        title: artistName(artist),
        alt: artistName(artist),
      });
      marker.on("click", () => onPinClick(artist));
      marker.addTo(map);
      markersRef.current.push(marker);
    });

    return () => {
      markersRef.current.forEach(m => m.remove());
    };
  }, [artists, myArtistIds, map, onPinClick]);

  return null;
}

// ── Main component ───────────────────────────────────────────
const BRISBANE: [number, number] = [-27.4705, 153.026];

export function ArtistMapOverlay({
  onClose,
  onOpenArtist,
  place,
  covered = false,
}: {
  onClose: () => void;
  onOpenArtist: (artist: ArtistRef) => void;
  /** Where the reader is, when they have shared it: the map opens there. */
  place?: { lat: number; lng: number } | null;
  /** An artist's page is open over the map. */
  covered?: boolean;
}) {
  const layer = useRef<HTMLDivElement>(null);
  useOverlayFocus(layer, ".discover-bar button");
  const { openChat, opening } = useArtistChat();
  const { isFavourited, toggleFavourite } = useFavourites();
  const [style, setStyle] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [moved, setMoved] = useState<L.LatLngBounds | null>(null);
  const [area, setArea] = useState<L.LatLngBounds | null>(null);
  const [selected, setSelected] = useState<ListedArtist | null>(null);

  const artists = trpc.auth.listArtists.useQuery();
  const conversations = trpc.conversations.list.useQuery(undefined, {
    staleTime: 30_000,
  });
  // the artists the reader already talks to
  const mine = useMemo(
    () =>
      new Set(
        (conversations.data ?? [])
          .map(c => c.otherUser?.id)
          .filter((id): id is string => !!id)
      ),
    [conversations.data]
  );
  const shown = useMemo(
    () =>
      (artists.data ?? []).filter(
        artist =>
          artist.lat &&
          artist.lng &&
          matchesArtist(artist, typed, style) &&
          (!area || area.contains([Number(artist.lat), Number(artist.lng)]))
      ),
    [artists.data, typed, style, area]
  );
  const everywhere = () => {
    setArea(null);
    setMoved(null);
  };
  const count = artists.data
    ? `${shown.length} artist${shown.length === 1 ? "" : "s"}${area ? " in this area" : ""}`
    : artists.error
      ? ""
      : "Loading artists…";

  return (
    <motion.div
      ref={layer}
      role="dialog"
      aria-label="Artist map"
      data-tour-surface="Artist map"
      className="tf-root am-map"
      tabIndex={-1}
      inert={covered}
      initial={{ y: "100%" }}
      animate={{ y: 0 }}
      exit={{ y: "100%" }}
      transition={{ type: "spring", stiffness: 300, damping: 35 }}
      onKeyDown={e => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        if (selected) setSelected(null);
        else onClose();
      }}
    >
      <div className="am-canvas">
        <MapContainer
          center={place ? [place.lat, place.lng] : BRISBANE}
          zoom={13}
          scrollWheelZoom
          style={{ height: "100%", width: "100%" }}
          zoomControl={false}
        >
          <TileLayer
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          />
          <MapEventTracker onMoved={setMoved} />
          <ArtistPins
            artists={shown}
            myArtistIds={mine}
            onPinClick={setSelected}
          />
        </MapContainer>
      </div>

      <div className="am-top">
        <div className="am-solid am-bar">
          <IconButton icon="close" label="Close artist map" onClick={onClose} />
          <div className="tf-grow">
            <h2 className="am-title">Artist map</h2>
            <p className="tf-sub" role="status">
              {count}
            </p>
          </div>
        </div>
        <TextField
          className="am-search"
          label="Search artists on the map"
          hideLabel
          type="search"
          enterKeyHint="search"
          placeholder="Name, style or suburb"
          value={typed}
          onChange={next => {
            setTyped(next);
            everywhere();
          }}
        />
        <Chips
          scroll
          className="am-styles"
          label="Styles"
          options={ARTIST_STYLES}
          value={style as (typeof ARTIST_STYLES)[number] | null}
          onChange={next => {
            setStyle(next);
            everywhere();
          }}
          allowNone
        />
        {artists.error && !artists.data ? (
          <div className="am-solid am-note" role="alert">
            <StatusLine tone="attention">Couldn’t load artists</StatusLine>
            <p className="tf-sub">Check your connection, then try again.</p>
            <Button small onClick={() => void artists.refetch()}>
              Try again
            </Button>
          </div>
        ) : null}
      </div>

      {selected ? (
        <button
          type="button"
          className="am-scrim"
          aria-label="Close artist"
          onClick={() => setSelected(null)}
        />
      ) : (
        <div className="am-low">
          <ul className="am-solid am-key" aria-label="Key">
            <li>
              <i className="am-dot am-dot--mine" aria-hidden="true" />
              My artists
            </li>
            <li>
              <i className="am-dot" aria-hidden="true" />
              Other artists
            </li>
          </ul>
          {moved ? (
            <Button
              small
              kind="white"
              icon="search"
              onClick={() => {
                setArea(moved);
                setMoved(null);
              }}
            >
              Search this area
            </Button>
          ) : area ? (
            <Button small kind="white" onClick={everywhere}>
              Search everywhere
            </Button>
          ) : null}
        </div>
      )}

      <AnimatePresence>
        {selected ? (
          <motion.div
            className="am-solid am-picked"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", stiffness: 350, damping: 35 }}
          >
            <ArtistCard
              artist={selected}
              saved={isFavourited(selected.id)}
              opening={opening === selected.id}
              onOpen={() => onOpenArtist(refOf(selected))}
              onToggleSaved={() => toggleFavourite(selected.id)}
              onMessage={() => void openChat(selected.id)}
            />
            <Button small block kind="quiet" onClick={() => setSelected(null)}>
              Back to the map
            </Button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}
