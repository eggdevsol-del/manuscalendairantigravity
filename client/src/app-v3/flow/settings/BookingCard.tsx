import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { PUBLIC_WEB_ORIGIN } from "@/const";
import { useDebounce } from "@/hooks/useDebounce";
import { trpc } from "@/lib/trpc";
import {
  SLUG_REASON_WORDS,
  slugProblem,
  type SlugStatus,
} from "@shared/publicSlug";
import { Button, CopyButton, TextField, Toggle } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icons";
import { AvatarOrb } from "../Ring";
import { FlowSheet } from "../Sheet";
import { toast } from "../Toast";
import { flushHeld, readableError, useConfirmed } from "../useConfirmed";
import { Wallpaper } from "../Wallpaper";
import { SavedTick, useSavedTick } from "./SavedTick";
import { useSerialSave } from "./useSerialSave";
import "./settings.css";

/** The characters a link name is made of: 3 to 50 lower-case letters, numbers or hyphens. A new name
 *  must also pass shared/publicSlug's rules (single hyphens, not at either end, not a reserved word). */
export const SLUG_PATTERN = /^[a-z0-9-]{3,50}$/;
const SLUG_MAX = 50;
const BIO_MAX = 500;

/** What is typed, made into a link name: lower case, and only letters, numbers and hyphens. */
export function cleanSlug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, SLUG_MAX);
}

/** Where clients open the link. In the store app the page itself runs on the device, so this is the public site. */
const host = () => {
  try {
    return (
      new URL(PUBLIC_WEB_ORIGIN).host.replace(/^www\./, "") || "tattoi.app"
    );
  } catch {
    return "tattoi.app";
  }
};

type Funnel = {
  publicSlug?: string | null;
  funnelEnabled?: number | boolean | null;
};

/**
 * Settings: the booking page. A small phone shows what a new client opens from the link, and follows
 * the switch, the link name and the line about you as they change.
 *
 * The preview reads the same fields as the page clients open (feed.getPublicArtistProfile). The
 * switch is held for Undo, then saved. Turning it off leaves the page up with its button reading
 * "Bookings are currently closed", so the words here say exactly that. The line about you saves as
 * typing pauses. The link name never saves by itself: a changed name must be confirmed, because the
 * new one is what the page goes by from then on. The old name keeps opening the page and the booking
 * request, shop and events (it is kept for the artist, so no one else can take it), and the confirm
 * says so.
 */
export function BookingCard({
  className,
  id,
}: {
  className?: string;
  id?: string;
}) {
  const { user } = useAuth();
  const funnel = trpc.funnel.getFunnelSettings.useQuery();
  const settings = trpc.artistSettings.get.useQuery();
  // the live page lists the same work, in the same order, under its button
  const portfolio = trpc.portfolio.list.useQuery();
  const utils = trpc.useUtils();
  const update = trpc.funnel.updateFunnelSettings.useMutation();
  const profile = trpc.auth.updateProfile.useMutation();
  const tick = useSavedTick();
  const titleId = useId();

  const data = funnel.data as Funnel | null | undefined;
  const savedSlug = data?.publicSlug || "";
  const storedOn = data
    ? data.funnelEnabled !== 0 &&
      data.funnelEnabled !== false &&
      !!data.funnelEnabled
    : false;
  const [on, setOn] = useState<boolean | null>(null);
  const enabled = on ?? storedOn;

  const [slug, setSlug] = useState<string | null>(null);
  const link = slug ?? savedSlug;
  const debounced = useDebounce(link, 400);
  const changed = link !== savedSlug;
  // the rules shared with the server are checked here first; only a name that passes is sent
  const localProblem = changed && link.length >= 3 ? slugProblem(link) : null;
  const check = trpc.funnel.checkSlugAvailability.useQuery(
    { slug: debounced },
    {
      enabled: changed && debounced.length >= 3 && !slugProblem(debounced),
      retry: false,
    }
  );
  const status = check.data as SlugStatus | undefined;
  const [confirming, setConfirming] = useState(false);

  const [bio, setBio] = useState<string | null>(null);
  const savedBio = (user as { bio?: string | null } | null)?.bio ?? "";

  const toggle = useConfirmed<{ next: boolean; from: boolean }>({
    run: ({ next }) => update.mutateAsync({ funnelEnabled: next }),
    optimistic: ({ next, from }) => {
      setOn(next);
      return () => setOn(from);
    },
    text: ({ next }) => (next ? "Opening bookings" : "Closing bookings"),
    undoneText: ({ from }) =>
      from ? "Still taking bookings" : "Bookings stay closed",
    onDone: (_r, { next }) => {
      utils.funnel.getFunnelSettings.setData(undefined, (old: any) =>
        old ? { ...old, funnelEnabled: next ? 1 : 0 } : old
      );
      setOn(null);
      tick.show();
      void utils.funnel.invalidate();
      void utils.artistSettings.invalidate();
      void utils.feed.invalidate();
    },
  });
  const flushToggle = useRef(toggle.flush);
  flushToggle.current = toggle.flush;
  useEffect(() => () => flushToggle.current(), []);

  const bioSaver = useSerialSave<string>({
    send: value => profile.mutateAsync({ bio: value }),
    onSaved: () => {
      tick.show();
      void utils.auth.me.invalidate();
    },
    onError: e => {
      toast(readableError(e), { tone: "attention" });
      setBio(null);
      void utils.auth.me.invalidate();
    },
  });
  // once the saved line matches what was typed, the field follows the saved one again
  useEffect(() => {
    if (bio !== null && bio === savedBio && !bioSaver.busy) setBio(null);
  }, [bio, savedBio, bioSaver.busy]);

  const row = settings.data as
    | {
        displayName?: string | null;
        showCity?: number | boolean | null;
        keywords?: string | null;
        publicOpenings?: number | boolean | null;
        businessName?: string | null;
        businessAddress?: string | null;
        showStudioAddress?: number | boolean | null;
      }
    | undefined;
  // the same choices getPublicArtistProfile makes for the live page
  const name = row?.displayName || user?.name || "Artist";
  const bioNow = bio ?? savedBio;
  const city = row?.showCity
    ? (user as { city?: string | null } | null)?.city
    : null;
  const work = (
    (portfolio.data ?? []) as Array<{
      id: number;
      displayUrl?: string | null;
      imageUrl?: string | null;
    }>
  )
    .filter(item => item.displayUrl || item.imageUrl)
    .slice(0, 4);
  const keywords = (row?.keywords ?? "")
    .split(",")
    .map(k => k.trim())
    .filter(Boolean);

  const shell = (body: ReactNode) => (
    <div className={cx("tf-root", className)}>
      <section
        id={id}
        className="tf-card tf-set-card tf-set-card--jump"
        aria-labelledby={titleId}
      >
        <header className="tf-set-head">
          <div>
            <h2 className="tf-h" id={titleId}>
              Booking page
            </h2>
            <p className="tf-sub">
              What a new client sees when they tap your link.
            </p>
          </div>
          <SavedTick on={tick.on} words="Booking page saved" />
        </header>
        {body}
      </section>
    </div>
  );

  if (!data) {
    return shell(
      funnel.isError || (funnel.isFetched && !data) ? (
        <div className="tf-set-note" role="alert">
          <span className="tf-sub">Your booking page could not be loaded.</span>
          <Button small onClick={() => void funnel.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <p className="tf-sub" role="status">
          Loading your booking page
        </p>
      )
    );
  }

  const state:
    | "short"
    | "format"
    | "reserved"
    | "checking"
    | "taken"
    | "free"
    | "own"
    | "error"
    | "same" = !changed
    ? "same"
    : link.length < 3
      ? "short"
      : localProblem
        ? localProblem
        : link !== debounced || check.isFetching
          ? "checking"
          : check.isError
            ? "error"
            : status?.reason === "own"
              ? "own"
              : status?.available === false
                ? status.reason === "format" || status.reason === "reserved"
                  ? status.reason
                  : "taken"
                : status?.available
                  ? "free"
                  : "checking";
  const hint = {
    same: savedSlug ? SLUG_REASON_WORDS.own : "Choose a name for your link",
    short: "Use at least 3 letters or numbers",
    format: SLUG_REASON_WORDS.format,
    reserved: SLUG_REASON_WORDS.reserved,
    checking: "Checking it is free",
    taken: SLUG_REASON_WORDS.taken,
    free: "This name is free",
    own: SLUG_REASON_WORDS.own,
    error: "Couldn’t check this name. Try again in a moment",
  }[state];
  const bad =
    state === "short" ||
    state === "format" ||
    state === "reserved" ||
    state === "taken" ||
    state === "error";
  const url = savedSlug ? `${PUBLIC_WEB_ORIGIN}/book/${savedSlug}` : "";

  return shell(
    <>
      <div className="tf-line tf-line--between tf-set-ctl">
        <span className="tf-set-lab" id={`${titleId}-on`}>
          Taking bookings
        </span>
        <Toggle
          checked={enabled}
          labelledBy={`${titleId}-on`}
          disabled={!savedSlug}
          onChange={next => {
            if (toggle.state === "held") {
              toggle.discard();
              if (next === storedOn) {
                setOn(null);
                return;
              }
            }
            toggle.confirm({ next, from: storedOn });
          }}
        />
      </div>
      <p className="tf-sub tf-set-book-status">
        {!savedSlug
          ? "Choose a link name below to put your page up."
          : enabled
            ? "Clients can open your page and send requests."
            : "Your page stays up and says bookings are closed, with its request button turned off until you turn this back on."}
      </p>
      <OpeningsRow
        stored={!!Number(row?.publicOpenings ?? 0)}
        ready={!!settings.data}
        taking={enabled && !!savedSlug}
        onSaved={() => tick.show()}
      />
      <StudioRow
        stored={Number(row?.showStudioAddress ?? 0) === 1}
        ready={!!settings.data}
        studio={[row?.businessName, row?.businessAddress]
          .map(part => (part ?? "").trim())
          .filter(Boolean)
          .join(", ")}
        onSaved={() => tick.show()}
      />
      <div className="tf-set-book">
        <div
          className={cx("tf-set-phone", !enabled && "is-closed")}
          aria-hidden="true"
        >
          <Wallpaper mini />
          <div className="tf-set-pg">
            <div className="tf-set-pg-body">
              <AvatarOrb name={name} src={user?.avatar} size={34} />
              <div className="tf-set-pg-name">{name}</div>
              <div className="tf-set-pg-handle">@{link || "your-name"}</div>
              <div
                className={cx("tf-set-pg-bio", !bioNow.trim() && "is-empty")}
              >
                {bioNow.trim() || "Add a line about you"}
              </div>
              {city || keywords.length ? (
                <div className="tf-set-pg-facts">
                  {city ? (
                    <div>
                      <i />
                      <span>{city}</span>
                    </div>
                  ) : null}
                  {keywords.length ? (
                    <div>
                      <i />
                      <span>{keywords.slice(0, 4).join(" · ")}</span>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div className="tf-set-pg-cta">
                {enabled
                  ? "Request a booking"
                  : "Bookings are currently closed"}
              </div>
              {work.length ? (
                <div className="tf-set-pg-work">
                  <span>Selected work</span>
                  <div>
                    {work.map(item => (
                      <img
                        key={item.id}
                        src={(item.displayUrl || item.imageUrl)!}
                        alt=""
                        loading="lazy"
                      />
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
          <div className="tf-set-pg-url">
            <Icon name="lock" size={9} />
            <span>
              {host()}/book/{link || "your-name"}
            </span>
          </div>
        </div>
        <div className="tf-set-book-side">
          {savedSlug ? (
            <>
              <p className="tf-sub tf-set-book-status">
                This is what clients see when they open your link.
              </p>
              <a
                className="tf-btn tf-btn--small"
                href={url}
                target="_blank"
                rel="noopener noreferrer"
              >
                View as a visitor
              </a>
              <CopyButton text={url}>Copy link</CopyButton>
            </>
          ) : (
            <p className="tf-sub tf-set-book-status">
              Your page goes up once you choose a link name.
            </p>
          )}
        </div>
      </div>
      <div className="tf-field">
        <label className="tf-label" htmlFor={`${titleId}-slug`}>
          <span>Your link</span>
        </label>
        <div className="tf-set-link">
          <span className="tf-set-link-pre" aria-hidden="true">
            {host()}/book/
          </span>
          <input
            id={`${titleId}-slug`}
            className="tf-input"
            value={link}
            maxLength={SLUG_MAX}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${titleId}-slug-hint`}
            aria-invalid={bad && state !== "error" ? true : undefined}
            onChange={e => {
              const raw = e.target.value;
              const clean = cleanSlug(raw);
              // keep the caret where it was, less any characters taken out before it
              const at = e.target.selectionStart ?? raw.length;
              const pos = cleanSlug(raw.slice(0, at)).length;
              setSlug(clean);
              if (clean !== raw)
                requestAnimationFrame(() => {
                  try {
                    e.target.setSelectionRange(pos, pos);
                  } catch {
                    // not a text field any more
                  }
                });
            }}
            onKeyDown={e => {
              if (e.key === "Enter" && state === "free") {
                e.preventDefault();
                setConfirming(true);
              }
            }}
          />
        </div>
        <span
          id={`${titleId}-slug-hint`}
          className={cx(
            "tf-hint",
            bad && "tf-hint--bad",
            (state === "free" || state === "own") && "tf-hint--good"
          )}
          role="status"
        >
          {hint}
        </span>
      </div>
      {changed ? (
        <div className="tf-set-link-acts">
          <Button
            small
            kind="primary"
            disabled={state !== "free"}
            onClick={() => setConfirming(true)}
          >
            {savedSlug ? "Change link" : "Use this link"}
          </Button>
          <Button small kind="quiet" onClick={() => setSlug(null)}>
            {savedSlug ? `Keep ${savedSlug}` : "Clear"}
          </Button>
        </div>
      ) : null}
      <TextField
        label="One line about you"
        multiline
        rows={2}
        maxLength={BIO_MAX}
        value={bioNow}
        counter={`${bioNow.length} of ${BIO_MAX}`}
        hint="Shown on your booking page and your profile."
        onChange={v => {
          setBio(v);
          bioSaver.save(v, { soon: true });
        }}
        onBlur={() => bioSaver.flush()}
      />
      <SlugSheet
        open={confirming}
        from={savedSlug}
        to={link}
        firstTime={!savedSlug}
        onClose={() => setConfirming(false)}
        isTaken={async () => {
          // the server masks its own "already taken" error, so ask again whether the name is free
          try {
            const again = await utils.funnel.checkSlugAvailability.fetch(
              { slug: link },
              { staleTime: 0 }
            );
            if (again?.available === false) {
              void utils.funnel.checkSlugAvailability.invalidate();
              return true;
            }
          } catch {
            // the check itself failed: fall back to the error the change gave
          }
          return false;
        }}
        onConfirm={async () => {
          await update.mutateAsync(
            savedSlug
              ? { publicSlug: link }
              : { publicSlug: link, funnelEnabled: true }
          );
          utils.funnel.getFunnelSettings.setData(undefined, (old: any) =>
            old
              ? {
                  ...old,
                  publicSlug: link,
                  ...(savedSlug ? {} : { funnelEnabled: 1 }),
                }
              : old
          );
          setSlug(null);
          tick.show();
          void utils.funnel.invalidate();
          void utils.artistSettings.invalidate();
          void utils.feed.invalidate();
        }}
      />
    </>
  );
}

/**
 * "Show my next openings": off by default. On, the page shows each service's next opening and lets a
 * new client pick a preferred time from the openings (start times only, 14 days ahead, never what is
 * booked). It saves at once (artistSettings.upsert); the switch shows the saved value and, while
 * saving, the value asked for. A failure puts it back and says so.
 */
function OpeningsRow({
  stored,
  ready,
  taking,
  onSaved,
}: {
  stored: boolean;
  ready: boolean;
  taking: boolean;
  onSaved: () => void;
}) {
  const utils = trpc.useUtils();
  const save = trpc.artistSettings.upsert.useMutation();
  const labelId = useId();
  const [asked, setAsked] = useState<boolean | undefined>(undefined);
  const [error, setError] = useState("");
  const on = asked ?? stored;
  const change = async (next: boolean) => {
    setError("");
    setAsked(next);
    try {
      await save.mutateAsync({ publicOpenings: next });
      utils.artistSettings.get.setData(undefined, (old: any) =>
        old ? { ...old, publicOpenings: next ? 1 : 0 } : old
      );
      onSaved();
      void utils.artistSettings.get.invalidate();
      void utils.booking.publicOpenings.invalidate();
    } catch {
      setError("Showing your openings did not save. Try again.");
    } finally {
      setAsked(undefined);
    }
  };
  return (
    <>
      <div className="tf-set-rem-row">
        <span className="tf-grow">
          <span className="tf-set-lab" id={labelId}>
            Show my next openings
          </span>
          <span className="tf-cap tf-set-block">
            {on
              ? taking
                ? "Your page shows when each service is next open, and new clients can pick a preferred time. Only start times inside your hours show, at least a day ahead and up to 2 weeks out, never what is booked. A picked time holds nothing: you confirm it in the quote."
                : "On, and shown again once you are taking bookings."
              : "Off: your page shows no dates or times. Clients ask and you reply with a quote."}
          </span>
        </span>
        <Toggle
          checked={on}
          labelledBy={labelId}
          disabled={!ready || save.isPending}
          onChange={next => void change(next)}
        />
      </div>
      {error ? (
        <p className="tf-set-warn" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

/**
 * "Show my studio name and address": off by default, so the studio stays between the artist and their
 * clients. On, the public page shows the studio name and address (Business details). It saves at once,
 * as the openings switch does; a failure puts it back and says so.
 */
function StudioRow({
  stored,
  ready,
  studio,
  onSaved,
}: {
  stored: boolean;
  ready: boolean;
  /** The studio name and address as saved in Business details, or "" when neither is. */
  studio: string;
  onSaved: () => void;
}) {
  const utils = trpc.useUtils();
  const save = trpc.artistSettings.upsert.useMutation();
  const labelId = useId();
  const [asked, setAsked] = useState<boolean | undefined>(undefined);
  const [error, setError] = useState("");
  const on = asked ?? stored;
  const change = async (next: boolean) => {
    setError("");
    setAsked(next);
    try {
      await save.mutateAsync({ showStudioAddress: next ? 1 : 0 });
      utils.artistSettings.get.setData(undefined, (old: any) =>
        old ? { ...old, showStudioAddress: next ? 1 : 0 } : old
      );
      onSaved();
      void utils.artistSettings.get.invalidate();
      void utils.feed.invalidate();
    } catch {
      setError("Showing your studio did not save. Try again.");
    } finally {
      setAsked(undefined);
    }
  };
  return (
    <>
      <div className="tf-set-rem-row">
        <span className="tf-grow">
          <span className="tf-set-lab" id={labelId}>
            Show my studio name and address
          </span>
          <span className="tf-cap tf-set-block">
            {!on
              ? "Off: your page shows no address. Your clients still see it on their booking."
              : studio
                ? `Your page shows ${studio}.`
                : "On, but you have no studio name or address yet. Add them in Business details."}
          </span>
        </span>
        <Toggle
          checked={on}
          labelledBy={labelId}
          disabled={!ready || save.isPending}
          onChange={next => void change(next)}
        />
      </div>
      {error ? (
        <p className="tf-set-warn" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

/**
 * The confirm for a new link name: it says the old page and booking link still work but shop and
 * event links change, and it is sent once.
 */
function SlugSheet({
  open,
  from,
  to,
  firstTime,
  onClose,
  onConfirm,
  isTaken,
}: {
  open: boolean;
  from: string;
  to: string;
  firstTime: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  isTaken: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  useEffect(() => {
    if (!open) return;
    setError("");
    // a change still held for Undo is sent now, so its pill does not sit over this sheet
    flushHeld();
  }, [open]);
  const go = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      await onConfirm();
      onClose();
    } catch (e) {
      // the server's own refusals (taken in the same moment, a name it will not give) come through
      // as they are; anything else may hide that the name went, so ask again
      const code = (e as { data?: { code?: string } } | null)?.data?.code;
      setError(
        code === "CONFLICT" || code === "BAD_REQUEST"
          ? readableError(e)
          : (await isTaken())
            ? "Someone else has that link name now. Close this and try another."
            : readableError(e)
      );
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return (
    <FlowSheet
      open={open}
      onClose={() => !busy && onClose()}
      title={firstTime ? "Put your page up" : "Change your link"}
      trapBack
    >
      <div className="tf-stack">
        <p className="tf-set-sheet-line">
          Your link becomes{" "}
          <b>
            {host()}/book/{to}
          </b>
          .
        </p>
        {firstTime ? (
          <p className="tf-sub">
            Your booking page goes up at this link and clients can send requests
            from it.
          </p>
        ) : (
          <p className="tf-sub">
            The old link,{" "}
            <b>
              {host()}/book/{from}
            </b>
            , still opens your page, booking form, shop and events, and no one
            else can take it. Use the new one from now on wherever you share it:
            your Instagram bio, your website, messages.
          </p>
        )}
        {error ? (
          <p className="tf-set-warn" role="alert">
            {error}
          </p>
        ) : null}
        <Button kind="primary" big disabled={busy} onClick={() => void go()}>
          {busy ? "Changing" : firstTime ? "Use this link" : "Change my link"}
        </Button>
        <Button kind="quiet" block disabled={busy} onClick={onClose}>
          {firstTime ? "Not now" : `Keep ${from}`}
        </Button>
      </div>
    </FlowSheet>
  );
}
