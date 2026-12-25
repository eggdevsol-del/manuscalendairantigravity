import { useEffect, useRef } from "react";
import { motion } from "framer-motion";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button, Card, FlowScreen, StatusLine, TopBar } from "@/app-v3/flow";
import { ArtistPage } from "@/app-v3/flow/public";

/**
 * The artist's own page (the one their link opens), laid over Discover. Closing it leaves the feed
 * where it was. Its request button, paused notice and request sheet are the page's own.
 */
export default function DiscoverArtistPage({
  artistId,
  artistName,
  slug,
  onClose,
}: {
  artistId: string;
  artistName: string;
  slug: string | null;
  onClose: () => void;
}) {
  const { user: viewer } = useAuth();
  const root = useRef<HTMLDivElement>(null);
  const profile = trpc.feed.getPublicArtistProfile.useQuery(
    { slug: slug ?? "" },
    { enabled: !!slug, retry: false }
  );
  // the contact details the artist shows to signed-in clients; the page opens without waiting for them
  const contact = trpc.feed.getArtistPublicProfile.useQuery(
    { artistId },
    { staleTime: 60_000, retry: false }
  );

  // focus moves to the page, and back to the button that opened it
  useEffect(() => {
    const opener = document.activeElement;
    root.current?.focus({ preventScroll: true });
    return () => {
      requestAnimationFrame(() => {
        const back =
          opener instanceof HTMLElement &&
          opener.isConnected &&
          !opener.closest("[inert]")
            ? opener
            : document.querySelector<HTMLElement>(
                ".artist-focus-pill .artist-focus-pill-book"
              );
        back?.focus({ preventScroll: true });
      });
    };
  }, []);

  const artist = profile.data;
  const missing =
    !slug ||
    (!profile.isLoading &&
      (!profile.error || profile.error.data?.code === "NOT_FOUND"));
  return (
    <motion.div
      ref={root}
      role="region"
      aria-label={`${artistName}’s page`}
      tabIndex={-1}
      className="discover-artist-page"
      initial={{ x: "100%" }}
      animate={{ x: 0 }}
      exit={{ x: "100%" }}
      transition={{ type: "tween", duration: 0.25, ease: [0.12, 0, 0.04, 1] }}
      // a sheet on this page is drawn outside it and takes its own Escape
      onKeyDown={e => {
        if (
          e.key === "Escape" &&
          !e.defaultPrevented &&
          e.currentTarget.contains(e.target as Node)
        )
          onClose();
      }}
    >
      <div className="tf-wall" aria-hidden="true" />
      {artist ? (
        <ArtistPage
          artist={artist}
          viewer={viewer}
          slug={slug ?? ""}
          onBack={onClose}
          contact={contact.data}
        />
      ) : (
        <FlowScreen
          name="artist-page"
          className="pa-page"
          restoreScroll={false}
        >
          <TopBar
            left={
              <Button small icon="back" onClick={onClose}>
                Discover
              </Button>
            }
          />
          {slug && profile.isLoading ? (
            <Card className="pa-state" aria-busy="true">
              <p className="tf-sub" role="status">
                Loading {artistName}’s page…
              </p>
            </Card>
          ) : missing ? (
            <Card className="pa-state">
              <h1 className="tf-h">This page is unavailable</h1>
              <p className="tf-sub">
                {artistName}’s page can’t be opened right now.
              </p>
            </Card>
          ) : (
            <Card className="pa-state" role="alert">
              <StatusLine tone="attention">This page didn’t load</StatusLine>
              <p className="tf-sub">Check your connection, then try again.</p>
              <div>
                <Button small onClick={() => void profile.refetch()}>
                  Try again
                </Button>
              </div>
            </Card>
          )}
        </FlowScreen>
      )}
    </motion.div>
  );
}
