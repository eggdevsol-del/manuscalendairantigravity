import { AvatarOrb, IconButton, Photo, StatusLine } from "@/app-v3/flow";
import { artistArea, artistName, type ListedArtist } from "./artistList";
import { HeartButton } from "./HeartButton";

/**
 * An artist in the list and on the map: who they are and where. The card opens their page, where a
 * request is made; saving them and messaging them are buttons of their own.
 */
export function ArtistCard({
  artist,
  saved,
  opening,
  onOpen,
  onToggleSaved,
  onMessage,
}: {
  artist: ListedArtist;
  saved: boolean;
  /** Their chat is being opened. */
  opening: boolean;
  onOpen: () => void;
  onToggleSaved: () => void;
  onMessage: () => void;
}) {
  const name = artistName(artist);
  const facts = [
    artistArea(artist),
    artist.distance != null ? `${artist.distance.toFixed(1)} km away` : "",
    artist.bookingCount > 0
      ? `${artist.bookingCount} booking${artist.bookingCount === 1 ? "" : "s"}`
      : "",
  ].filter(Boolean);
  const styles = (artist.keywords ?? "")
    .split(",")
    .map(word => word.trim())
    .filter(Boolean)
    .slice(0, 4);
  return (
    <div className="tf-card tf-card--flush dc-artist">
      <button
        type="button"
        className="dc-artist-open"
        aria-label={`Open ${name}’s page`}
        onClick={onOpen}
      >
        {artist.funnelBannerUrl ? (
          <Photo src={artist.funnelBannerUrl} alt="" ratio="3 / 1" radius={0} />
        ) : null}
        <span className="dc-artist-who">
          <AvatarOrb name={name} src={artist.avatar} size={48} />
          <span className="tf-row-main">
            <span className="tf-row-title">{name}</span>
            {facts.length ? (
              <span className="tf-row-sub">{facts.join(" · ")}</span>
            ) : null}
            {styles.length ? (
              <span className="tf-row-sub">{styles.join(" · ")}</span>
            ) : null}
          </span>
        </span>
      </button>
      <div className="dc-artist-foot">
        <span className="tf-grow">
          {artist.bookingEnabled ? null : (
            <StatusLine tone="waiting">Bookings are paused</StatusLine>
          )}
        </span>
        <HeartButton name={name} saved={saved} onToggle={onToggleSaved} />
        <IconButton
          icon="message"
          label={opening ? `Opening your chat with ${name}` : `Message ${name}`}
          aria-busy={opening}
          disabled={opening}
          onClick={onMessage}
        />
      </div>
    </div>
  );
}
