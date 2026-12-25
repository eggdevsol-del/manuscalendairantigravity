import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import type { CancellationPolicy } from "@shared/cancellationPolicy";
import { MIN_PLATFORM_FEE_CENTS, PAYMENT_TIERS } from "@shared/fees";
import type { PublicService } from "@shared/publicServices";
import { trpc } from "@/lib/trpc";
import { ReportDialog } from "../../components/ReportDialog";
import { landingFor } from "../../design/primitives";
import { useArtistWallpaper, type WallpaperId } from "../../design/wallpaper";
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
import {
  PickTime,
  RETURN_KEY,
  returnPath,
  type BookNowService,
} from "./PickTime";
import "./public.css";

/**
 * What feed.getPublicArtistProfile sends: nothing private. Prices, lengths and sittings come only for
 * a service whose artist shows its price, the deposit percentage only beside a shown price, and the
 * studio only when the artist shows it. Openings come from their own query, also opt-in.
 */
export interface PublicArtistProfile {
  id: string;
  displayName: string;
  avatar: string | null;
  slug: string | null;
  city: string | null;
  bio: string | null;
  showCity: boolean;
  bookingEnabled: boolean;
  services: PublicService[];
  /** The deposit checkout charges, sent only when a service shows its price. */
  depositPercent?: number | null;
  /** True when the artist's plan fixes that percentage; otherwise it is their usual deposit, since a
   *  quote may set another. Missing reads as usual. */
  depositFixed?: boolean | null;
  /** The artist's cancellation policy, or the standard one: read before a deposit is paid. */
  cancellationPolicy?: CancellationPolicy | null;
  /** The studio name and address, sent only when the artist shows them. */
  studio?: { name: string | null; address: string | null } | null;
  keywords: string[];
  portfolio: WorkItem[];
  /** Set when the page was opened by a link name the artist moved away from: their link now. */
  movedTo?: string | null;
  /** The artist's wallpaper, sent only when they share it with clients (or to the artist themselves). */
  wallpaper?: WallpaperId | null;
}

/** The address with its last part (the old link name) swapped for the artist's link now. */
export function movedPath(path: string, movedTo: string): string {
  const parts = path.split("/");
  const last = parts.length - 1 - [...parts].reverse().findIndex(Boolean);
  if (last >= parts.length) return `/${encodeURIComponent(movedTo)}`;
  parts[last] = encodeURIComponent(movedTo);
  return parts.join("/");
}

/** What feed.getArtistPublicProfile adds for a signed-in client: only what the artist chose to show. */
export interface ArtistContact {
  email?: string | null;
  phone?: string | null;
  website?: string | null;
}

/** A saved website as a link: with https:// when the artist typed none, or "" when it is not a web address. */
export function websiteHref(website: string): string {
  const typed = website.trim();
  if (/^https?:\/\//i.test(typed)) return typed;
  return typed && !/^[a-z][a-z\d+.-]*:(?!\d)/i.test(typed)
    ? `https://${typed}`
    : "";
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

/** "45 min", "3 h", "2 h 30 min". */
export function lengthWords(minutes: number): string {
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

const sittingsWords = (n: number) => `${n} sitting${n === 1 ? "" : "s"}`;

/** How long a sitting is, in the words a client sizes a tattoo by. */
function sizeWords(minutes: number): string {
  if (minutes <= 75) return "about an hour";
  if (minutes <= 150) return "a couple of hours";
  if (minutes <= 300) return "a half day";
  return "a full day";
}

/**
 * "Usually a half day, from A$400": the smallest piece the artist shows a price and length for, or ""
 * when none shows both.
 */
export function sizeHint(services: readonly PublicService[]): string {
  let best: PublicService | null = null;
  for (const s of services)
    if (
      s.priceCents &&
      s.durationMinutes &&
      (!best || s.priceCents < best.priceCents!)
    )
      best = s;
  return best
    ? `Usually ${sizeWords(best.durationMinutes!)}, from ${formatAudShort(best.priceCents!)}`
    : "";
}

/**
 * What a service row says: its price (or By quote), and its length and sittings when sent. The price is
 * of one sitting: with more than one it says so, and gives the whole, one sitting's price times the
 * sittings, as the quote works it out (servicesEdit serviceQuote, shared/fees).
 */
export function serviceWords(service: PublicService): {
  trail: string;
  facts: string;
  label: string;
} {
  const many = (service.sittings ?? 1) > 1;
  const each = many ? " a sitting" : "";
  const price = service.priceCents
    ? `${formatAudShort(service.priceCents)}${each}`
    : "";
  const facts = [
    service.durationMinutes
      ? `${lengthWords(service.durationMinutes)}${many ? " each" : ""}`
      : "",
    service.sittings ? sittingsWords(service.sittings) : "",
    many && service.priceCents
      ? `from ${formatAudShort(service.priceCents * service.sittings!)} in all`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    trail: price ? `From ${price}` : "By quote",
    facts,
    label: [
      price ? `from ${price}` : "priced by quote",
      facts.split(" · ").join(", "),
    ]
      .filter(Boolean)
      .join(", "),
  };
}

/**
 * The deposit fact's title. The percentage is stated as what holds the date only where the plan fixes
 * it; elsewhere it is the artist's usual one, since a quote may set another.
 */
export function depositWords(
  percent: number | null | undefined,
  fixed: boolean | null | undefined
): string {
  if (typeof percent !== "number" || !(percent > 0))
    return "A deposit holds your date";
  return fixed === true
    ? `A ${percent}% deposit holds your date`
    : `Usually a ${percent}% deposit holds your date`;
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
 * artist unless they show a service's price: then its row says "From A$x" (a sitting, when it takes
 * more than one) with its length and sittings, the deposit fact names the percentage (as the usual one
 * unless the plan fixes it), and "Good to know" gives a size
 * hint; every other service says "By quote". The studio line shows only when the artist shows it.
 * Free times are private too unless the artist turns on "Show my next openings"
 * (booking.publicOpenings answers null otherwise): then each service says when it is next open, on
 * the artist's clock, and nothing here holds or promises that time.
 */
export function ArtistPage({
  artist,
  viewer,
  slug,
  openRequest = false,
  onBack,
  contact,
}: {
  artist: PublicArtistProfile;
  viewer: PublicViewer | null;
  /** The slug in the address, when the profile has none of its own. */
  slug: string;
  /** /book/:slug and /start/:slug open the request at once. */
  openRequest?: boolean;
  /** Set when the page is laid over Discover: Back returns there instead of leaving. */
  onBack?: () => void;
  contact?: ArtistContact | null;
}) {
  const [location, navigate] = useLocation();
  const utils = trpc.useUtils();
  // the page wears the artist's wallpaper when they share it; the visitor's own comes back on leaving
  useArtistWallpaper(artist.wallpaper);
  // an old link name: the address follows the artist to their link now, without a new history entry.
  // The page loaded for the old name is first given to the new one, so the host's query for the new
  // address already has it: the page (and a request sheet already open) stays up, with no reload.
  // Laid over Discover the address is Discover's own, so it is left alone.
  const overlay = !!onBack;
  useEffect(() => {
    const movedTo = artist.movedTo;
    if (overlay || !movedTo || !location) return;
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
  }, [artist.movedTo, location, navigate, overlay, slug, utils]);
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
  // Book now: the service whose times are open in the Pick a time sheet, and a time picked before
  // signing in (?book=<service>&at=<time>, kept as the sign-in page's way back)
  const [booking, setBooking] = useState<{
    service: BookNowService;
    start: string | null;
  } | null>(null);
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
  // Book now shows only when the artist turned on all three (bookNow, the price, openings), for a
  // client or a visitor who will sign in as one. The iPhone and Android apps offer it too: a tattoo is
  // a real-world service, paid by card on the same form as a quote's deposit
  const depositPct =
    typeof artist.depositPercent === "number" && artist.depositPercent > 0
      ? artist.depositPercent
      : null;
  const bookable = (service: PublicService): BookNowService | null =>
    service.bookNow &&
    service.priceCents &&
    service.durationMinutes &&
    (service.sittings ?? 1) === 1 &&
    depositPct &&
    open &&
    !!openings.data &&
    viewer?.id !== artist.id &&
    (!viewer || viewer.role === "client")
      ? {
          name: service.name,
          priceCents: service.priceCents,
          minutes: service.durationMinutes,
        }
      : null;
  const bookNowList = artist.services
    .map(bookable)
    .filter((x): x is BookNowService => !!x);
  const bookNowKey = bookNowList.map(b => b.name).join("|");
  // back from signing in: open the sheet again on the service and time picked before
  useEffect(() => {
    if (!bookNowKey || typeof window === "undefined") return;
    const query = new URLSearchParams(window.location.search);
    const name = query.get("book");
    if (!name) return;
    const service = bookNowList.find(b => b.name === name);
    query.delete("book");
    const at = query.get("at");
    query.delete("at");
    const rest = query.toString();
    navigate(
      `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`,
      {
        replace: true,
      }
    );
    if (service) setBooking({ service, start: at });
    // read once the bookable services are known (bookNowKey names them), not on every render
  }, [bookNowKey]);
  // each shows only when the server sent it: the artist turned it on
  const anyPrice = artist.services.some(s => !!s.priceCents);
  const hint = sizeHint(artist.services);
  const studioLine = !!(artist.studio?.name || artist.studio?.address);

  const website = contact?.website ? websiteHref(contact.website) : "";
  const contactRows: {
    icon: IconName;
    title: string;
    value: string;
    href: string;
    outside?: boolean;
  }[] = [];
  if (contact?.email)
    contactRows.push({
      icon: "send",
      title: "Email",
      value: contact.email,
      href: `mailto:${contact.email}`,
    });
  if (contact?.phone)
    contactRows.push({
      icon: "phone",
      title: "Phone",
      value: contact.phone,
      href: `tel:${contact.phone}`,
    });
  if (contact?.website && website)
    contactRows.push({
      icon: "link",
      title: "Website",
      value: contact.website,
      href: website,
      outside: true,
    });

  const work = artist.portfolio;
  const hero = work.find(item => !isVideo(item) && item.imageUrl) ?? work[0];
  const isClient = viewer?.role === "client";
  const own = viewer?.id === artist.id;
  // an artist cannot request from their own page: the server refuses it
  const canAsk = open && !own;
  const requestArtist: RequestArtist = {
    id: artist.id,
    displayName: artist.displayName,
    // with no link name of theirs, a draft is kept under the artist, never shared with another's
    slug: handle || artist.id,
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
      restoreScroll={!onBack}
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
          onBack ? (
            <Button small icon="back" onClick={onBack} className="pa-glass">
              Discover
            </Button>
          ) : viewer ? (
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
          {studioLine ? (
            <Fact
              icon="pin"
              title={artist.studio?.name || artist.studio?.address || ""}
              sub={
                artist.studio?.name && artist.studio.address
                  ? artist.studio.address
                  : "Studio"
              }
            />
          ) : null}
          <Fact
            icon="money"
            title="Quoted to your idea"
            sub={
              hint
                ? `${hint}. ${first} sends a price before you pay anything`
                : `${first} sends a price before you pay anything`
            }
          />
          <Fact
            icon="lock"
            title={depositWords(artist.depositPercent, artist.depositFixed)}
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
              const words = serviceWords(service);
              const lines = [
                service.description,
                words.facts,
                next ? `Next opening ${next}` : "",
              ].filter(Boolean);
              return (
                <Row
                  key={service.name}
                  title={service.name}
                  sub={
                    lines.length
                      ? lines.map((line, i) => (
                          <span key={i}>
                            {i ? <br /> : null}
                            {line}
                          </span>
                        ))
                      : undefined
                  }
                  trail={words.trail}
                  chevron={canAsk}
                  label={
                    canAsk
                      ? `Request ${service.name}, ${words.label}${next ? `, next opening ${next}` : ""}`
                      : undefined
                  }
                  onClick={
                    canAsk ? () => ask({ service: service.name }) : undefined
                  }
                />
              );
            })}
          </Card>
          {bookNowList.length ? (
            <div
              className="tf-stack tf-stack--tight pa-booknow"
              role="group"
              aria-label="Book now"
            >
              {bookNowList.map(service => (
                <Button
                  key={service.name}
                  kind="primary"
                  icon="calendar"
                  onClick={() => setBooking({ service, start: null })}
                >
                  {bookNowList.length > 1
                    ? `Book ${service.name} now`
                    : "Book now"}
                </Button>
              ))}
            </div>
          ) : null}
          <p className="pa-note">
            {anyPrice
              ? `${first} prices each tattoo to the idea. A price shown is where it starts, and your quote has yours.`
              : `${first} prices each tattoo to the idea, so the price comes in your quote.`}
            {anyOpening
              ? ` Openings are a guide and are not held until your deposit is paid${openingZone && viewerZone && viewerZone !== openingZone ? `. Times are in ${zoneWords(openingZone)}` : ""}.`
              : ""}
          </p>
        </section>
      ) : null}

      {contactRows.length ? (
        <section className="pa-links" aria-label="Contact">
          <Card className="pa-linkcard">
            {contactRows.map(row => (
              <a
                key={row.title}
                className="tf-row"
                href={row.href}
                {...(row.outside
                  ? { target: "_blank", rel: "noopener noreferrer" }
                  : {})}
              >
                <span className="pa-fact-icon" aria-hidden="true">
                  <Icon name={row.icon} size={20} />
                </span>
                <span className="tf-row-main">
                  <span className="tf-row-title">{row.title}</span>
                  <span className="tf-row-sub">{row.value}</span>
                </span>
              </a>
            ))}
          </Card>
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

      {booking && depositPct ? (
        <PickTime
          open={!!booking}
          onClose={() => setBooking(null)}
          slug={handle}
          artistName={artist.displayName}
          artistAvatar={artist.avatar}
          service={booking.service}
          depositPercent={depositPct}
          policy={artist.cancellationPolicy}
          viewer={viewer}
          initialStart={booking.start}
          onRequest={() => {
            const name = booking.service.name;
            setBooking(null);
            ask({ service: name });
          }}
          onSignIn={start => {
            try {
              window.sessionStorage.setItem(
                RETURN_KEY,
                returnPath(
                  window.location.pathname,
                  booking.service.name,
                  start || null
                )
              );
            } catch {
              // no storage: they come back to the page and pick again
            }
            navigate("/login");
          }}
        />
      ) : null}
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
