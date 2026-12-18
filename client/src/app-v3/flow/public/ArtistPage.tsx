import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { MIN_PLATFORM_FEE_CENTS, PAYMENT_TIERS } from "@shared/fees";
import { trpc } from "@/lib/trpc";
import { ReportDialog } from "../../components/ReportDialog";
import { landingFor } from "../../design/primitives";
import { Button, Card, Row, StatusLine, Steps } from "../controls";
import { FlowScreen, TopBar } from "../FlowScreen";
import { Icon, type IconName } from "../icons";
import { formatAudShort } from "../money";
import { AvatarOrb } from "../Ring";
import { toast } from "../Toast";
import { readableError } from "../useConfirmed";
import { requestSteps } from "./RequestSent";
import { openingLabel, zoneWords } from "./request";
import {
  RequestSheet,
  firstName,
  type RequestArtist,
  type RequestPrefill,
} from "./RequestSheet";
import { WorkViewer, isVideo, workAlt, type WorkItem } from "./WorkViewer";
import "./public.css";

/** What feed.getPublicArtistProfile sends: nothing private (no prices, openings or address). */
export interface PublicArtistProfile {
  id: string;
  displayName: string;
  avatar: string | null;
  slug: string | null;
  city: string | null;
  bio: string | null;
  showCity: boolean;
  bookingEnabled: boolean;
  services: { name: string; description: string }[];
  keywords: string[];
  portfolio: WorkItem[];
  /** Set when the page was opened by a link name the artist moved away from: their link now. */
  movedTo?: string | null;
}

/** The address with its last part (the old link name) swapped for the artist's link now. */
export function movedPath(path: string, movedTo: string): string {
  const parts = path.split("/");
  const last = parts.length - 1 - [...parts].reverse().findIndex(Boolean);
  if (last >= parts.length) return `/${encodeURIComponent(movedTo)}`;
  parts[last] = encodeURIComponent(movedTo);
  return parts.join("/");
}

export interface PublicViewer {
  id: string;
  role: string;
  name?: string | null;
}

/** The booking fee the client pays on each payment, in the words of shared/fees. */
export function bookingFeeText(): string {
  const pct = Math.round(PAYMENT_TIERS.free.platformFeeRate * 1000) / 10;
  return `Booking fee ${pct}% (min ${formatAudShort(MIN_PLATFORM_FEE_CENTS)}) on each payment`;
}

function Fact({
  icon,
  title,
  sub,
}: {
  icon: IconName;
  title: string;
  sub: string;
}) {
  return (
    <li className="pa-fact">
      <span className="pa-fact-icon" aria-hidden="true">
        <Icon name={icon} size={20} />
      </span>
      <span className="pa-fact-main">
        <span className="pa-fact-title">{title}</span>
        <span className="pa-fact-sub">{sub}</span>
      </span>
    </li>
  );
}

/**
 * An artist's public page in Flow: their work melting into the wallpaper, who they are, the few facts
 * worth knowing before asking, their work and services, and one way to ask. Prices are private to the
 * artist, so services say "By quote". Free times are private too unless the artist turns on "Show my
 * next openings" (booking.publicOpenings answers null otherwise): then each service says when it is
 * next open, on the artist's clock, and nothing here holds or promises that time.
 */
export function ArtistPage({
  artist,
  viewer,
  slug,
  openRequest = false,
}: {
  artist: PublicArtistProfile;
  viewer: PublicViewer | null;
  /** The slug in the address, when the profile has none of its own. */
  slug: string;
  /** /book/:slug and /start/:slug open the request at once. */
  openRequest?: boolean;
}) {
  const [location, navigate] = useLocation();
  const utils = trpc.useUtils();
  // an old link name: the address follows the artist to their link now, without a new history entry.
  // The page loaded for the old name is first given to the new one, so the host's query for the new
  // address already has it: the page (and a request sheet already open) stays up, with no reload.
  useEffect(() => {
    const movedTo = artist.movedTo;
    if (!movedTo || !location) return;
    const next = movedPath(location, movedTo);
    if (next === location) return;
    const loaded = utils.feed.getPublicArtistProfile.getData({ slug });
    if (loaded) {
      const { movedTo: _old, ...page } = loaded;
      utils.feed.getPublicArtistProfile.setData(
        { slug: movedTo },
        current => current ?? page
      );
    }
    navigate(`${next}${window.location.search}${window.location.hash}`, {
      replace: true,
    });
  }, [artist.movedTo, location, navigate, slug, utils]);
  const open = artist.bookingEnabled !== false;
  const first = firstName(artist.displayName);
  const handle = artist.slug || slug;
  const [request, setRequest] = useState<{
    open: boolean;
    prefill: RequestPrefill | null;
  }>({
    open: openRequest && open,
    prefill: null,
  });
  const [viewing, setViewing] = useState<number | null>(null);
  const [reporting, setReporting] = useState(false);
  const message = trpc.conversations.getOrCreate.useMutation();
  const openings = trpc.booking.publicOpenings.useQuery(
    { slug: handle },
    { enabled: open && !!handle, staleTime: 60_000, retry: false }
  );
  const openingZone = openings.data?.timeZone ?? "";
  const nextOpening = (name: string) => {
    const at = openings.data?.services.find(
      s => s.serviceName === name
    )?.nextOpening;
    return at && openingZone ? openingLabel(at, openingZone) : "";
  };
  const viewerZone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return "";
    }
  })();
  const anyOpening = artist.services.some(s => nextOpening(s.name));

  const work = artist.portfolio;
  const hero = work.find(item => !isVideo(item) && item.imageUrl) ?? work[0];
  const isClient = viewer?.role === "client";
  const own = viewer?.id === artist.id;
  // an artist cannot request from their own page: the server refuses it
  const canAsk = open && !own;
  const requestArtist: RequestArtist = {
    id: artist.id,
    displayName: artist.displayName,
    slug: handle,
    bookingEnabled: open,
    services: artist.services,
  };
  const ask = (prefill: RequestPrefill | null = null) =>
    setRequest({ open: true, prefill });

  async function messageArtist() {
    if (!viewer || message.isPending) return;
    try {
      const c = await message.mutateAsync({
        artistId: artist.id,
        clientId: viewer.id,
      });
      if (c?.id) navigate(`/chat/${c.id}`);
    } catch (e) {
      toast(readableError(e), { tone: "attention" });
    }
  }

  return (
    <FlowScreen
      name="artist-page"
      className={hero ? "pa-page pa-page--hero" : "pa-page"}
    >
      {hero?.imageUrl ? (
        <div className="pa-hero" aria-hidden="true">
          <img
            src={hero.imageUrl}
            alt=""
            fetchPriority="high"
            decoding="async"
          />
          <i className="pa-hero-veil" />
        </div>
      ) : null}
      <TopBar
        left={
          viewer ? (
            <Button
              small
              icon="back"
              href={landingFor(viewer.role)}
              className="pa-glass"
            >
              {isClient ? "My booking" : "Home"}
            </Button>
          ) : null
        }
        right={
          viewer ? null : (
            <Button small href="/login" className="pa-glass">
              Sign in
            </Button>
          )
        }
      />

      <header className="pa-head">
        <AvatarOrb name={artist.displayName} src={artist.avatar} size={68} />
        <h1 className="pa-name">{artist.displayName}</h1>
        {handle || (artist.showCity && artist.city) ? (
          <p className="pa-handle">
            {handle ? <span>@{handle}</span> : null}
            {handle && artist.showCity && artist.city ? (
              <i className="pa-sep" aria-hidden="true" />
            ) : null}
            {artist.showCity && artist.city ? (
              <span className="pa-city">
                <Icon name="pin" size={16} />
                {artist.city}
              </span>
            ) : null}
          </p>
        ) : null}
        {artist.bio ? <p className="pa-bio">{artist.bio}</p> : null}
        {artist.keywords.length ? (
          <p className="pa-keywords">{artist.keywords.join(" · ")}</p>
        ) : null}
      </header>

      {open ? null : (
        <Card className="pa-paused" role="status">
          <StatusLine tone="waiting">Bookings are paused</StatusLine>
          <p className="tf-sub">
            {first} is not taking new requests right now. Have a look around and
            check back soon.
          </p>
          {isClient && !own ? (
            <div>
              <Button
                small
                icon="message"
                disabled={message.isPending}
                onClick={() => void messageArtist()}
              >
                {message.isPending ? "Opening…" : `Message ${first}`}
              </Button>
            </div>
          ) : null}
        </Card>
      )}

      <section className="tf-card pa-know" aria-labelledby="pa-know">
        <h2 className="tf-over pa-over" id="pa-know">
          Good to know
        </h2>
        <ul className="pa-facts">
          <Fact
            icon="money"
            title="Quoted to your idea"
            sub={`${first} sends a price before you pay anything`}
          />
          <Fact
            icon="lock"
            title="A deposit holds your date"
            sub="The rest is paid later, by your sitting"
          />
          <Fact
            icon="send"
            title="Free to ask"
            sub="Sending a request costs nothing and books nothing"
          />
          <Fact
            icon="card"
            title={bookingFeeText()}
            sub="Paid by you, and always shown before you pay"
          />
        </ul>
      </section>

      <section className="tf-card pa-how" aria-labelledby="pa-how">
        <h2 className="tf-over pa-over" id="pa-how">
          How it works
        </h2>
        <Steps
          labels={requestSteps(first)}
          current={open ? 0 : -1}
          label="How booking works"
        />
      </section>

      {work.length ? (
        <section className="pa-section" aria-labelledby="pa-work">
          <h2 className="tf-over pa-over" id="pa-work">
            Selected work
          </h2>
          <div className="tf-hscroll pa-work">
            {work.map((item, i) => (
              <button
                key={item.id}
                type="button"
                className="pa-work-item"
                aria-label={`Open ${isVideo(item) ? "video" : "photo"}: ${workAlt(item, artist.displayName)}`}
                onClick={() => setViewing(i)}
              >
                {item.imageUrl ? (
                  <img
                    src={item.imageUrl}
                    alt=""
                    loading={i < 3 ? "eager" : "lazy"}
                    decoding="async"
                    draggable={false}
                  />
                ) : null}
                {isVideo(item) ? (
                  <span className="pa-work-video" aria-hidden="true">
                    Video
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {artist.services.length ? (
        <section className="pa-section" aria-labelledby="pa-services">
          <h2 className="tf-over pa-over" id="pa-services">
            Services
          </h2>
          <Card className="pa-services">
            {artist.services.map(service => {
              const next = open ? nextOpening(service.name) : "";
              return (
                <Row
                  key={service.name}
                  title={service.name}
                  sub={
                    service.description || next ? (
                      <>
                        {service.description}
                        {service.description && next ? <br /> : null}
                        {next ? `Next opening ${next}` : null}
                      </>
                    ) : undefined
                  }
                  trail="By quote"
                  chevron={canAsk}
                  label={
                    canAsk
                      ? `Request ${service.name}, priced by quote${next ? `, next opening ${next}` : ""}`
                      : undefined
                  }
                  onClick={
                    canAsk ? () => ask({ service: service.name }) : undefined
                  }
                />
              );
            })}
          </Card>
          <p className="pa-note">
            {first} prices each tattoo to the idea, so the price comes in your
            quote.
            {anyOpening
              ? ` Openings are a guide and are not held until your deposit is paid${openingZone && viewerZone && viewerZone !== openingZone ? `. Times are in ${zoneWords(openingZone)}` : ""}.`
              : ""}
          </p>
        </section>
      ) : null}

      <section className="pa-links" aria-label="More">
        {handle ? (
          <Card className="pa-linkcard">
            <Row
              lead={
                <span className="pa-fact-icon" aria-hidden="true">
                  <Icon name="tag" size={20} />
                </span>
              }
              title="Shopfront"
              sub={`${first}’s shop on Tattoi`}
              chevron
              href={`/shop/${encodeURIComponent(handle)}`}
            />
          </Card>
        ) : null}
        {viewer && !own ? (
          <Button
            kind="quiet"
            small
            icon="flag"
            className="pa-report"
            onClick={() => setReporting(true)}
          >
            Report this profile
          </Button>
        ) : null}
      </section>

      {own ? (
        <p className="pa-own" role="note">
          This is how clients see your page
        </p>
      ) : (
        <div className="pa-cta">
          <Button kind="primary" big disabled={!open} onClick={() => ask()}>
            {open ? "Request a tattoo" : "Bookings are paused"}
          </Button>
        </div>
      )}

      <RequestSheet
        open={request.open && !own}
        onClose={() => setRequest(r => ({ ...r, open: false }))}
        artist={requestArtist}
        prefill={request.prefill}
      />
      <WorkViewer
        open={viewing != null}
        onClose={() => setViewing(null)}
        items={work}
        start={viewing ?? 0}
        artistName={artist.displayName}
        request={own ? "none" : open ? "open" : "paused"}
        onWant={item => {
          setViewing(null);
          // a video with no poster has no picture to attach: ask without it
          ask(
            item.imageUrl
              ? {
                  work: {
                    url: item.imageUrl,
                    alt: workAlt(item, artist.displayName),
                  },
                }
              : null
          );
        }}
      />
      {viewer && !own ? (
        <ReportDialog
          open={reporting}
          onClose={() => setReporting(false)}
          target={{
            reportedUserId: artist.id,
            artistSlug: handle || undefined,
          }}
          subject="this profile"
        />
      ) : null}
    </FlowScreen>
  );
}
