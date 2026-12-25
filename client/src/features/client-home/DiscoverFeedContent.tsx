import { ClientOffers } from "@/app-v3/components/Offers";
import { Fragment } from "react";
/**
 * DiscoverFeedContent — Feed cards without header/container
 * ─────────────────────────────────────────────────────────
 * Renders only the feed cards for embedding inside ClientHome.
 * The header and scroll container are managed by the parent.
 */
import "../feed/feed.css";
import React, { useCallback, useRef, useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import { FeedCard, type FeedCardData } from "../feed/FeedCard";
import { useLocation } from "wouter";
import { X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/app-v3/flow";
import { DiscoverState } from "./DiscoverState";

/** A feed card, and whether its artist is taking requests (feed.getDiscoverFeed). */
export type DiscoverCard = FeedCardData & { bookingEnabled?: boolean };

interface DiscoverFeedContentProps {
  onImageTap?: (card: DiscoverCard) => void;
  onArtistProfileTap?: (card: DiscoverCard) => void;
}

export default function DiscoverFeedContent({
  onImageTap,
  onArtistProfileTap,
}: DiscoverFeedContentProps) {
  const [, setLocation] = useLocation();
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const [activeTag, setActiveTag] = useState<string | null>(null);

  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    isLoading,
    isError,
    refetch,
  } = trpc.feed.getDiscoverFeed.useInfiniteQuery(
    { limit: 10, tag: activeTag || undefined },
    {
      getNextPageParam: lastPage => lastPage.nextCursor ?? undefined,
      initialCursor: 0,
    }
  );

  const utils = trpc.useUtils();

  // Infinite scroll observer
  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      entries => {
        if (
          entries[0].isIntersecting &&
          hasNextPage &&
          !isFetchingNextPage &&
          !isFetchNextPageError
        ) {
          fetchNextPage();
        }
      },
      { rootMargin: "400px" }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  const toggleLikeMutation = trpc.portfolio.toggleLike.useMutation({
    onSettled: () => {
      utils.feed.getDiscoverFeed.invalidate();
      utils.feed.getArtistFeed.invalidate();
    },
  });

  const handleLike = useCallback(
    (id: number) => {
      return toggleLikeMutation.mutateAsync({ portfolioId: id });
    },
    [toggleLikeMutation]
  );

  const handleShare = useCallback((card: FeedCardData) => {
    toast.success("Link copied to clipboard");
  }, []);

  // One card per artist. The server already sends each artist once; this also holds if a newer piece
  // is posted while the feed is open and the next page brings the same artist again.
  const seenArtists = new Set<string>();
  const allCards = (
    data?.pages.flatMap(page =>
      page.cards.map(card => ({
        ...card,
        videoUrl: (card as any).videoUrl || null,
      }))
    ) ?? []
  ).filter(card => {
    if (seenArtists.has(card.artistId)) return false;
    seenArtists.add(card.artistId);
    return true;
  });

  const handleTagTap = useCallback((tag: string) => {
    setActiveTag(tag);
  }, []);

  const handleArtistTap = useCallback(
    (slug: string) => {
      // Find the card for this slug so we can pass full artist data to the profile overlay
      if (onArtistProfileTap) {
        const card = allCards.find(c => c.artistSlug === slug);
        if (card) {
          onArtistProfileTap(card);
          return;
        }
      }
      // Fallback: navigate (shouldn't normally reach here)
      setLocation(`/${slug}`);
    },
    [setLocation, onArtistProfileTap, allCards]
  );

  if (isLoading) return <DiscoverState loading="Loading artwork…" />;

  if (isError && !data)
    return (
      <DiscoverState
        failed="Couldn’t load the latest work"
        onRetry={() => void refetch()}
      />
    );

  if (allCards.length === 0)
    return activeTag ? (
      <DiscoverState
        title={`No work tagged ${activeTag}`}
        detail="Try another style, or see everyone’s work."
      >
        <Button small onClick={() => setActiveTag(null)}>
          Show all work
        </Button>
      </DiscoverState>
    ) : (
      <DiscoverState
        title="No work to show yet"
        detail="Artists’ work shows here once they add it."
      />
    );

  const offerAfter = new Map<number, number>();
  allCards.forEach((card, index) => {
    if (allCards[index + 1] && card.artistId !== allCards[index + 1].artistId)
      offerAfter.set(index, offerAfter.size);
  });
  return (
    <>
      {/* Active filter pill */}
      {activeTag && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 14px",
            position: "sticky",
            top: 0,
            zIndex: 10,
            background: "var(--color-bg-base)",
          }}
        >
          <button
            aria-label={`Clear ${activeTag} filter`}
            onClick={() => setActiveTag(null)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              background: "var(--secondary)",
              color: "var(--foreground)",
              border: "1px solid var(--border)",
              borderRadius: 100,
              padding: "5px 12px",
              minHeight: 44,
              fontSize: 12,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {activeTag}
            <X size={12} />
          </button>
          <span style={{ fontSize: 11, color: "var(--color-text-secondary)" }}>
            {allCards.length} post{allCards.length !== 1 ? "s" : ""}
          </span>
        </div>
      )}

      {/* Feed cards */}
      <div className="discover-feed-cards">
        {allCards.map((card, index) => (
          <Fragment key={`${card.id}-${index}`}>
            <FeedCard
              key={`${card.id}-${index}`}
              card={card}
              index={index}
              onLike={handleLike}
              onShare={handleShare}
              onArtistTap={handleArtistTap}
              onImageTap={onImageTap}
              onTagTap={handleTagTap}
              focusMode
              discoveryMode
              compact
            />
            {offerAfter.has(index) && (
              <ClientOffers index={offerAfter.get(index)} />
            )}
          </Fragment>
        ))}
      </div>

      {/* Infinite scroll trigger */}
      <div ref={loadMoreRef} className="discover-feed-load-more">
        {isFetchingNextPage && (
          <div className="tf-root">
            <p className="tf-sub" role="status">
              Loading more…
            </p>
          </div>
        )}
      </div>
      {isFetchNextPageError && !isFetchingNextPage && (
        <DiscoverState
          failed="Couldn’t load more work"
          onRetry={() => void fetchNextPage()}
        />
      )}
    </>
  );
}
