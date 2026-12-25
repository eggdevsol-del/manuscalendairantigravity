/**
 * ClientFeedTab.tsx
 * ─────────────────────────────────────────────────────────
 * Client home feed: Discover Artists + My Artists.
 *
 * Changes:
 * - Outer "Discover Nearby" container is invisible (no card border/bg)
 * - Full width, responsive
 * - Discover artist cards include Message + Consultation buttons
 * - "Request consultation" opens the shared request sheet (app-v3/flow/public)
 * - Floating search pill is transparent outside the pill shape
 */

import { useState, useMemo, useRef, useEffect } from "react";
import { toast } from "sonner";
import { MessageCircle, MapPin, Search, X, ChevronRight, CalendarPlus, Loader2 } from "lucide-react";
import { ClientArtistCard } from "@/features/client-profile/ClientArtistCard";
import { ArtistMapOverlay } from "@/features/client-profile/ArtistMapOverlay";
import { FavouriteHeartButton } from "@/features/client-profile/FavouriteHeartButton";
import { useFavourites } from "@/features/client-profile/useFavourites";
import { Input } from "@/components/ui/input";
import { trpc } from "@/lib/trpc";
import { AnimatePresence, motion } from "framer-motion";
import { useLocation } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { PortfolioExpand } from "@/features/client-profile/PortfolioExpand";
import { RequestSheet } from "@/app-v3/flow/public";
import { readableError } from "@/app-v3/flow/useConfirmed";

const STYLE_FILTERS = [
  "All", "Realism", "Portrait", "Black & Grey", "Colour",
  "Tāmoko", "Traditional", "Neo-Trad", "Geometric",
  "Watercolour", "Fine Line", "Blackwork", "Japanese",
];

// ── Discover Artist Card ─────────────────────────────────────
function DiscoverArtistCard({
  artist,
  clientId,
  isFavourited,
  onToggleFavourite,
}: {
  artist: any;
  clientId: string;
  isFavourited: boolean;
  onToggleFavourite: (artistId: string) => void;
}) {
  const [, setLocation] = useLocation();
  const [expanded, setExpanded] = useState(false);
  // the request sheet: the artist's services and whether they are taking requests come when it is asked for
  const [asking, setAsking] = useState(false);
  const profile = trpc.feed.getArtistPublicProfile.useQuery(
    { artistId: artist.id },
    { enabled: asking, retry: false }
  );
  const page = profile.data;
  const paused = (page?.bookingEnabled ?? artist.bookingEnabled) === false;
  const loadingRequest = asking && !page && profile.isFetching;
  const utils = trpc.useUtils();

  const getOrCreate = trpc.conversations.getOrCreate.useMutation();
  const openingChat = useRef(false);
  const [isOpeningChat, setIsOpeningChat] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const displayName =
    artist.displayName || artist.businessName || artist.name || "Artist";
  const bannerUrl = artist.funnelBannerUrl || null;
  const avatarUrl = artist.avatar || null;
  const location =
    artist.city ||
    (artist.businessAddress ? artist.businessAddress.split(",")[0] : null);
  const keywordList = (artist.keywords || "")
    .split(",")
    .map((k: string) => k.trim())
    .filter(Boolean);

  const handleMessage = async () => {
    if (openingChat.current) return;
    if (!clientId) {
      setChatError("Please sign in again to open this chat.");
      return;
    }
    openingChat.current = true;
    setIsOpeningChat(true);
    setChatError(null);
    try {
      const conversation = await getOrCreate.mutateAsync({
        artistId: artist.id,
        clientId,
      });
      if (!conversation?.id) throw new Error("Conversation was not returned");
      void utils.conversations.list.invalidate();
      setLocation(`/chat/${conversation.id}`);
    } catch {
      setChatError("Chat couldn't open. Please try again.");
    } finally {
      openingChat.current = false;
      setIsOpeningChat(false);
    }
  };

  return (
    <div className="w-full rounded-2xl overflow-hidden bg-[#111] shadow-lg border border-border">
      {/* Portfolio, favourite, consultation and chat have independent targets. */}
      <div className="relative">
        <button
          type="button"
          aria-label={`${expanded ? "Hide" : "View"} ${displayName}'s portfolio`}
          aria-expanded={expanded}
          className="w-full text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
          onClick={() => setExpanded(prev => !prev)}
        >
          {/* Banner */}
          <div className="relative h-[100px] overflow-hidden">
            {bannerUrl ? (
              <img
                src={bannerUrl}
                alt=""
                className="absolute inset-0 w-full h-full object-cover"
              />
            ) : (
              <div className="absolute inset-0 bg-gradient-to-br from-primary/30 via-accent/20 to-primary/10" />
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-[#111] via-black/40 to-transparent" />
          </div>

          {/* Artist information remains part of the portfolio target. */}
          <div className="relative -mt-7 flex items-end gap-3 px-4 pb-3">
            <div className="w-12 h-12 rounded-full border-2 border-border overflow-hidden bg-secondary/50 shrink-0 shadow-lg">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={displayName}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center bg-primary">
                  <span className="text-primary-foreground font-bold text-lg">
                    {displayName.charAt(0).toUpperCase()}
                  </span>
                </div>
              )}
            </div>
            <div className="flex-1 min-w-0 pb-1">
              <p className="text-white font-bold text-base leading-tight truncate drop-shadow-md">
                {displayName}
              </p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5">
                {location && (
                  <div className="flex items-center gap-1">
                    <MapPin className="w-3 h-3 text-muted-foreground shrink-0" />
                    <p className="text-muted-foreground text-xs truncate">
                      {location}
                    </p>
                  </div>
                )}
                {artist.bookingCount !== undefined &&
                  artist.bookingCount > 0 && (
                    <span className="text-[10px] text-[var(--color-status-success-text)] font-bold bg-[var(--color-status-success-bg)] px-1.5 py-0.5 rounded shrink-0">
                      🔥 {artist.bookingCount} Booking
                      {artist.bookingCount !== 1 ? "s" : ""}
                    </span>
                  )}
                {artist.distance !== undefined &&
                  artist.distance !== null &&
                  artist.distance !== Infinity && (
                    <span className="text-[10px] text-[var(--color-status-info-text)] font-bold bg-[var(--color-status-info-bg)] px-1.5 py-0.5 rounded shrink-0">
                      📍 {artist.distance.toFixed(1)} km
                    </span>
                  )}
              </div>
              {paused && (
                <p className="text-white text-xs font-semibold mt-1">
                  Bookings are paused
                </p>
              )}
              {!expanded && (
                <p className="text-white/30 text-[10px] mt-0.5">
                  Tap to view portfolio
                </p>
              )}
            </div>
          </div>
        </button>
        {/* These sibling controls never toggle the portfolio. */}
        <div className="absolute right-4 top-3 flex items-center gap-1.5">
          <FavouriteHeartButton
            artistId={artist.id}
            isFavourited={isFavourited}
            onToggle={onToggleFavourite}
            className="w-11 h-11"
          />
          <button
            type="button"
            aria-label={
              loadingRequest
                ? "Opening the request"
                : paused
                  ? `Bookings are paused with ${displayName}`
                  : `Request consultation with ${displayName}`
            }
            aria-haspopup="dialog"
            aria-busy={loadingRequest}
            onClick={() => {
              if (asking && profile.error) void profile.refetch();
              else setAsking(true);
            }}
            className={`w-11 h-11 rounded-full border flex items-center justify-center transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary bg-secondary/50 text-white border-border ${
              paused ? "opacity-50" : ""
            }`}
          >
            {loadingRequest ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <CalendarPlus className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            aria-label={
              isOpeningChat ? "Opening chat" : `Chat with ${displayName}`
            }
            aria-busy={isOpeningChat}
            onClick={handleMessage}
            disabled={isOpeningChat}
            className="w-11 h-11 rounded-full bg-secondary/50 text-white border border-border flex items-center justify-center disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            {isOpeningChat ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <MessageCircle className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Keywords */}
      {keywordList.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-4 pb-3">
          {keywordList.slice(0, 4).map((kw: string) => (
            <span
              key={kw}
              className="px-2.5 py-0.5 rounded-full bg-card border border-border text-card-foreground text-[11px] font-medium"
            >
              {kw}
            </span>
          ))}
        </div>
      )}

      {chatError && (
        <div className="px-3 py-2 border-t border-border bg-card text-card-foreground">
          <p role="alert" className="text-sm text-[var(--v3-red)]">
            {chatError}
          </p>
          <button
            type="button"
            onClick={handleMessage}
            className="min-h-11 text-sm font-semibold text-primary"
          >
            Retry chat
          </button>
        </div>
      )}

      {asking && !page && profile.error && !profile.isFetching && (
        <div className="px-3 py-2 border-t border-border bg-card text-card-foreground">
          <p role="alert" className="text-sm text-[var(--v3-red)]">
            {readableError(profile.error)}
          </p>
          <button
            type="button"
            onClick={() => void profile.refetch()}
            className="min-h-11 text-sm font-semibold text-primary"
          >
            Try again
          </button>
        </div>
      )}
      {page && (
        <RequestSheet
          open={asking}
          onClose={() => setAsking(false)}
          artist={{
            id: artist.id,
            displayName: page.displayName,
            slug: page.slug || artist.id,
            bookingEnabled: page.bookingEnabled,
            services: page.services,
          }}
          pausedAction="Back to Discover"
        />
      )}

      {/* Expandable sections */}
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            key="portfolio"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: "spring", stiffness: 300, damping: 30 }}
            className="border-t border-border overflow-hidden"
          >
            <PortfolioExpand
              artistId={artist.id}
              artistName={displayName}
              showMessageCTA={false}
            />
            <div className="px-3 pb-4">
              <button
                type="button"
                onClick={handleMessage}
                disabled={isOpeningChat}
                aria-busy={isOpeningChat}
                className="w-full flex items-center justify-center gap-2 min-h-11 rounded-xl bg-primary text-primary-foreground font-semibold text-sm disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                {isOpeningChat ? (
                  <Loader2
                    className="w-4 h-4 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <MessageCircle className="w-4 h-4" aria-hidden="true" />
                )}
                {isOpeningChat ? "Opening chat…" : `Message ${displayName}`}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}


// ── Main feed tab ────────────────────────────────────────────
interface ClientFeedTabProps {
  conversations: any[];
  setIsShopExpanded: (expanded: boolean) => void;
}

export function ClientFeedTab({ conversations, setIsShopExpanded }: ClientFeedTabProps) {
  const { user } = useAuth();
  const clientId = user?.id || "";
  const { isFavourited, toggleFavourite } = useFavourites();

  const [searchQuery, setSearchQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState("All");
  const [mapOpen, setMapOpen] = useState(false);
  const [sortBy, setSortBy] = useState<"all" | "distance" | "popularity">("all");
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);

  useEffect(() => {
    if (sortBy === "distance" && !coords && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          setCoords({
            lat: position.coords.latitude,
            lng: position.coords.longitude,
          });
        },
        (error) => {
          toast.error("Location access denied. Distance sorting disabled.");
          setSortBy("all");
        },
        // Approximate is enough to sort by distance, and all the apps ask for.
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 }
      );
    }
  }, [sortBy, coords]);

  const { data: allArtists = [], isLoading: loadingArtists } = trpc.auth.listArtists.useQuery({
    lat: coords?.lat,
    lng: coords?.lng,
    sortBy,
  }, {
    staleTime: 30000,
  });

  // My Artists search filter
  const filteredConversations = useMemo(() => {
    if (!searchQuery.trim()) return conversations;
    const q = searchQuery.toLowerCase();
    return conversations.filter(conv => {
      const a = conv.otherUser;
      if (!a) return false;
      return (
        (a.name || "").toLowerCase().includes(q) ||
        (a.displayName || "").toLowerCase().includes(q) ||
        (a.keywords || "").toLowerCase().includes(q)
      );
    });
  }, [conversations, searchQuery]);

  // Discover artists filter
  const filteredDiscoverArtists = useMemo(() => {
    return (allArtists as any[]).filter(artist => {
      const keywords  = (artist.keywords     || "").toLowerCase();
      const name      = (artist.name          || "").toLowerCase();
      const dispName  = (artist.displayName   || "").toLowerCase();
      const bizName   = (artist.businessName  || "").toLowerCase();
      const q         = searchQuery.trim().toLowerCase();

      const matchesFilter = activeFilter === "All" || keywords.includes(activeFilter.toLowerCase());
      const matchesSearch = !q ||
        name.includes(q) || dispName.includes(q) ||
        bizName.includes(q) || keywords.includes(q);

      return matchesFilter && matchesSearch;
    });
  }, [allArtists, activeFilter, searchQuery]);

  return (
    <>
      {/* Full-screen map overlay */}
      <AnimatePresence>
        {mapOpen && (
          <ArtistMapOverlay
            onClose={() => setMapOpen(false)}
            conversations={conversations}
          />
        )}
      </AnimatePresence>

      <div className="flex flex-col h-full relative">
        <div className="flex-1 overflow-y-auto mobile-scroll px-4 pt-4 pb-[80px] space-y-6">

          {/* ── Discover Nearby — INVISIBLE outer container ─── */}
          {/* No card border/bg — full width, edge-to-edge inside padding */}
          <div>
            {/* Section header */}
            <div className="flex items-center gap-2 mb-3">
              <MapPin className="w-4 h-4 text-primary" />
              <h3 className="font-bold text-base">Discover Artists</h3>
            </div>

            {/* "See Artist Map" CTA */}
            <button
              onClick={() => setMapOpen(true)}
              className="w-full flex items-center justify-between px-4 py-3.5 mb-3 rounded-2xl bg-gradient-to-r from-primary/10 to-accent/10 hover:from-primary/15 hover:to-accent/15 border border-primary/20 transition-colors"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-primary/20 flex items-center justify-center">
                  <MapPin className="w-4 h-4 text-primary" />
                </div>
                <div className="text-left">
                  <p className="font-semibold text-sm">See Artist Map</p>
                  <p className="text-xs text-muted-foreground">
                    {(allArtists as any[]).filter((a: any) => a.lat && a.lng).length} artists on the map
                  </p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-muted-foreground" />
            </button>

            {/* Sorting chips */}
            <div className="flex gap-2 overflow-x-auto no-scrollbar mb-3">
              <button
                onClick={() => setSortBy("all")}
                className={`shrink-0 px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-all ${
                  sortBy === "all"
                    ? "bg-primary text-primary-foreground border-primary shadow-md"
                    : "bg-secondary/50 text-muted-foreground border-border hover:border-primary/50"
                }`}
              >
                All Artists
              </button>
              <button
                onClick={() => setSortBy("distance")}
                className={`shrink-0 px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-all ${
                  sortBy === "distance"
                    ? "bg-primary text-primary-foreground border-primary shadow-md"
                    : "bg-secondary/50 text-muted-foreground border-border hover:border-primary/50"
                }`}
              >
                Near Me
              </button>
              <button
                onClick={() => setSortBy("popularity")}
                className={`shrink-0 px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-all ${
                  sortBy === "popularity"
                    ? "bg-primary text-primary-foreground border-primary shadow-md"
                    : "bg-secondary/50 text-muted-foreground border-border hover:border-primary/50"
                }`}
              >
                Popular
              </button>
            </div>

            {/* Style filter chips */}
            <div className="flex gap-2 overflow-x-auto no-scrollbar mb-3">
              {STYLE_FILTERS.map(filter => (
                <button
                  key={filter}
                  onClick={() => setActiveFilter(filter)}
                  className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${
                    activeFilter === filter
                      ? "bg-primary text-primary-foreground border-primary shadow-md"
                      : "bg-secondary/50 text-muted-foreground border-border hover:border-primary/50"
                  }`}
                >
                  {filter}
                </button>
              ))}
            </div>

            {/* Discover artist cards */}
            <div className="space-y-3">
              {loadingArtists ? (
                <div className="flex items-center justify-center py-8 gap-2 text-muted-foreground text-sm">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Finding artists...
                </div>
              ) : filteredDiscoverArtists.length === 0 ? (
                <div className="text-center py-8">
                  <MapPin className="w-8 h-8 text-muted-foreground/30 mx-auto mb-2" />
                  <p className="text-muted-foreground text-sm">No artists match your search</p>
                </div>
              ) : (
                filteredDiscoverArtists.map((artist: any) => (
                  <DiscoverArtistCard
                    key={artist.id}
                    artist={artist}
                    clientId={clientId}
                    isFavourited={isFavourited(artist.id)}
                    onToggleFavourite={toggleFavourite}
                  />
                ))
              )}
            </div>
          </div>
        </div>

        {/* ─── Floating Search Pill — transparent outer wrapper ── */}
        <div
          className="absolute bottom-0 left-0 right-0 flex items-center justify-center px-4"
          style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}
        >
          <div className="relative w-full">
            <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none z-10" />
            <Input
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search by name, style, suburb..."
              className="w-full pl-10 pr-10 h-11 rounded-full bg-secondary border-border focus-visible:ring-primary shadow-lg"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
