/**
 * Discover, on /discover.
 * ─────────────────────────────────────────────────────────
 * Two sides, each with its own address so Back steps between them:
 * - the artwork feed (/discover)
 * - Find artists (/discover?view=artists): search, styles, near me, my artists and the map
 *
 * The client's home is /home: the house icon goes there. An artist opens as their own page, laid over
 * whichever side it was opened from. The bar hides on scroll down and returns on scroll up.
 * Tapping artwork shows more of that artist's work with a floating pill.
 */
import "./clientHome.css";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useSearch } from "wouter";
import { AnimatePresence, motion } from "framer-motion";
import { useAuth } from "@/_core/hooks/useAuth";
import { AvatarOrb, IconButton, TopBar } from "@/app-v3/flow";
import { ArtistMapOverlay } from "@/features/client-profile/ArtistMapOverlay";
import { useBottomNav } from "@/contexts/BottomNavContext";
import type { ArtistRef } from "./artistList";
import { ArtistSearch, type Place } from "./ArtistSearch";
import ArtistPortfolioFeed from "./ArtistPortfolioFeed";
import DiscoverArtistPage from "./DiscoverArtistPage";
import DiscoverFeedContent, { type DiscoverCard } from "./DiscoverFeedContent";

export const FIND_ARTISTS = "/discover?view=artists";

/** An artist whose work is being looked through. */
interface FocusedArtist extends ArtistRef {
  avatar: string | null;
  /** The artist has paused bookings: said beside their name. */
  paused: boolean;
  tappedImageId: number;
}

export default function ClientHome() {
  const { user } = useAuth();
  const finding = new URLSearchParams(useSearch()).get("view") === "artists";
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastScrollY = useRef(0);
  /** Where the artwork feed was left, for coming back from Find artists. */
  const feedScroll = useRef(0);
  const [headerHidden, setHeaderHidden] = useState(false);
  const { setBottomNavHidden } = useBottomNav();

  const [focused, setFocused] = useState<FocusedArtist | null>(null);
  /** The artist whose page is open, laid over everything else here. */
  const [page, setPage] = useState<ArtistRef | null>(null);
  const [map, setMap] = useState<{ place: Place | null } | null>(null);

  const focusArtwork = useCallback(
    (card: DiscoverCard) => {
      setFocused({
        id: card.artistId,
        name: card.artistName,
        avatar: card.artistAvatar,
        slug: card.artistSlug,
        paused: card.bookingEnabled === false,
        tappedImageId: card.id,
      });
      setBottomNavHidden(true);
    },
    [setBottomNavHidden]
  );
  const openCardArtist = useCallback(
    (card: DiscoverCard) =>
      setPage({
        id: card.artistId,
        name: card.artistName,
        slug: card.artistSlug,
      }),
    []
  );
  const leaveArtwork = useCallback(() => {
    setFocused(null);
    setHeaderHidden(false);
    setBottomNavHidden(false);
  }, [setBottomNavHidden]);

  // The bar hides on the way down and shows on the way up.
  const handleScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const y = event.currentTarget.scrollTop;
      const delta = y - lastScrollY.current;
      if (!finding) feedScroll.current = y;
      if (Math.abs(delta) > 8) {
        const down = delta > 0 && y > 60;
        setHeaderHidden(down);
        setBottomNavHidden(down);
      }
      lastScrollY.current = y;
    },
    [finding, setBottomNavHidden]
  );

  // Moving between the two sides starts with the bar showing and nothing laid over it.
  useEffect(() => {
    setHeaderHidden(false);
    setBottomNavHidden(false);
    setFocused(null);
    setPage(null);
    setMap(null);
    const top = finding ? 0 : feedScroll.current;
    lastScrollY.current = top;
    if (scrollRef.current) scrollRef.current.scrollTop = top;
  }, [finding, setBottomNavHidden]);

  // Ensure bottom nav is visible when leaving this page
  useEffect(() => () => setBottomNavHidden(false), [setBottomNavHidden]);

  const covered = !!focused || !!page || !!map;
  const barHidden = headerHidden || !!focused;
  return (
    <div
      data-tour-surface={
        focused ? "Artist artwork" : finding ? "Find artists" : "Discover"
      }
      className="tour-discover-surface"
    >
      <div
        className={`tf-root discover-bar${barHidden ? " is-hidden" : ""}`}
        inert={barHidden || covered}
      >
        <TopBar
          back={finding ? "/discover" : "/home"}
          align="left"
          title={finding ? "Find artists" : "Discover"}
          right={
            <>
              {finding ? null : (
                <IconButton
                  icon="search"
                  label="Find artists"
                  href={FIND_ARTISTS}
                />
              )}
              <IconButton icon="home" label="Home" href="/home" />
              <IconButton
                icon={
                  <AvatarOrb name={user?.name} src={user?.avatar} size={32} />
                }
                label="Your profile"
                href="/profile"
              />
            </>
          }
        />
      </div>

      {/* ── Whose work this is, while looking through it ── */}
      <AnimatePresence>
        {focused && (
          <motion.div
            className="artist-focus-pill"
            inert={!!page}
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            transition={{ duration: 0.25, ease: "easeOut" }}
          >
            <button className="artist-focus-pill-back" onClick={leaveArtwork}>
              Back
            </button>
            <div className="artist-focus-pill-avatar">
              {focused.avatar ? (
                <img src={focused.avatar} alt="" />
              ) : (
                <span aria-hidden="true">
                  {focused.name.charAt(0).toUpperCase()}
                </span>
              )}
            </div>
            <span className="artist-focus-pill-name">
              {focused.name}
              {focused.paused && (
                <span className="artist-focus-pill-paused">
                  Bookings are paused
                </span>
              )}
            </span>
            <button
              className="artist-focus-pill-book"
              onClick={() => setPage(focused)}
            >
              View artist
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Content ── */}
      <div
        className={`client-home-content${finding ? "" : " snap-scroll ivory-discovery-feed"}`}
        ref={scrollRef}
        inert={covered}
        onScroll={!focused ? handleScroll : undefined}
      >
        <div className="client-home-content-inner">
          {finding ? (
            <ArtistSearch
              onOpenArtist={setPage}
              onOpenMap={place => setMap({ place })}
            />
          ) : (
            <DiscoverFeedContent
              onImageTap={focusArtwork}
              onArtistProfileTap={openCardArtist}
            />
          )}
        </div>
      </div>

      {/* ── More of one artist's work (slides in on top, slides out to reveal beneath) ── */}
      <AnimatePresence>
        {focused && (
          <motion.div
            key="artist-focus-overlay"
            className="client-home-content discover-artwork snap-scroll"
            inert={!!page}
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{
              type: "tween",
              duration: 0.25,
              ease: [0.12, 0, 0.04, 1],
            }}
            style={{ zIndex: 2 }}
          >
            <ArtistPortfolioFeed
              artistId={focused.id}
              tappedImageId={focused.tappedImageId}
              onExit={leaveArtwork}
            />
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {map && (
          <ArtistMapOverlay
            key="artist-map"
            place={map.place}
            covered={!!page}
            onClose={() => setMap(null)}
            onOpenArtist={setPage}
          />
        )}
      </AnimatePresence>

      {/* ── The artist's page, laid over whatever it was opened from, which stays where it was left ── */}
      <AnimatePresence>
        {page && (
          <DiscoverArtistPage
            key="artist-page"
            artistId={page.id}
            artistName={page.name}
            slug={page.slug}
            onClose={() => setPage(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
