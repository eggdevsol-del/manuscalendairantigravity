import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { LegalConsent } from "../../pages/Legal";
import { Button, Check, Chips, StatusLine, TextField } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icons";
import { AvatarOrb } from "../Ring";
import { FlowSheet, SheetFoot } from "../Sheet";
import { readableError } from "../useConfirmed";
import { RequestSent, type SentRequest } from "./RequestSent";
import {
  MAX_IDEA,
  MAX_PHOTOS,
  OPENING_GONE,
  REQUESTS_PAUSED,
  MIN_IDEA,
  PLACEMENTS,
  SIZES,
  STYLES,
  WHEN,
  accountNeedsDob,
  consultationInput,
  dobInput,
  dobState,
  dropDraft,
  isPlacement,
  keepDraft,
  missing,
  nextStyles,
  openingDays,
  openingLabel,
  photoProblem,
  publicInput,
  readDraft,
  sendHint,
  validEmail,
  phoneOk,
  validPhone,
  zoneWords,
  type Missing,
  type RequestDraft,
  type RequestPhoto,
} from "./request";

/**
 * A refusal that sending again cannot change: the booking page is gone (NOT_FOUND), or the artist
 * is not taking requests (CONFLICT: not available, or the page was paused meanwhile). The server's
 * own words, or calm ones when it sends none.
 */
export function finalRefusal(error: unknown): string | null {
  const e = error as { data?: { code?: unknown }; message?: unknown } | null;
  const code = typeof e?.data?.code === "string" ? e.data.code : undefined;
  const said = typeof e?.message === "string" ? e.message.trim() : "";
  if (code === "NOT_FOUND")
    return said && said !== "NOT_FOUND"
      ? readableError(said)
      : "This booking page could not be found.";
  if (code === "CONFLICT" && said === REQUESTS_PAUSED) return REQUESTS_PAUSED;
  if (code === "CONFLICT" && /not available/i.test(said))
    return readableError(said);
  return null;
}

/** The picked time was taken, or is no longer offered, since the openings were read. */
export function openingGone(error: unknown): boolean {
  const e = error as { data?: { code?: unknown }; message?: unknown } | null;
  return (
    e?.data?.code === "CONFLICT" &&
    typeof e?.message === "string" &&
    e.message.trim() === OPENING_GONE
  );
}

export interface RequestArtist {
  id: string;
  displayName: string;
  slug: string;
  bookingEnabled: boolean;
  services: { name: string; description: string }[];
}

/** What the sheet opens with: a piece of the artist's work as a reference, or a service. */
export interface RequestPrefill {
  work?: { url: string; alt: string };
  service?: string;
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/**
 * Request a tattoo: one calm screen in place of the old six steps, then Sent. Everything typed is kept
 * for this artist while the page is open, so closing the sheet loses nothing.
 */
export function RequestSheet({
  open,
  onClose,
  artist,
  prefill,
  pausedAction,
}: {
  open: boolean;
  onClose: () => void;
  artist: RequestArtist;
  prefill?: RequestPrefill | null;
  /** The paused notice's button, when the sheet was not opened from the artist's page. */
  pausedAction?: string;
}) {
  const [sent, setSent] = useState<SentRequest | null>(null);
  const busy = useRef(false);
  // a new opening after Sent starts a new request
  useEffect(() => {
    if (open) setSent(null);
  }, [open]);
  return (
    <FlowSheet
      open={open}
      onClose={() => {
        if (!busy.current) onClose();
      }}
      tall
      title={sent ? "Request sent" : "Request a tattoo"}
      className="pa-request"
    >
      {sent ? (
        <RequestSent
          artistName={artist.displayName}
          sent={sent}
          onDone={onClose}
        />
      ) : !artist.bookingEnabled ? (
        <Paused artist={artist} onClose={onClose} action={pausedAction} />
      ) : (
        <RequestForm
          artist={artist}
          prefill={prefill}
          busyRef={busy}
          onSent={setSent}
        />
      )}
    </FlowSheet>
  );
}

function Paused({
  artist,
  onClose,
  action,
}: {
  artist: RequestArtist;
  onClose: () => void;
  action?: string;
}) {
  const first = firstName(artist.displayName);
  return (
    <>
      <div className="tf-card pa-paused" role="status">
        <StatusLine tone="waiting">Bookings are paused</StatusLine>
        <p className="tf-sub">
          {first} is not taking new requests right now. Check back soon.
        </p>
      </div>
      <Button block onClick={onClose}>
        {action ?? `Back to ${first}’s page`}
      </Button>
    </>
  );
}

/**
 * "Preferred time": the artist's openings for the chosen service, when they show them
 * (booking.publicOpenings answers null otherwise, and then nothing is drawn). Mounted only for a
 * signed-out request with a service: a signed-in request goes to the artist's thread, which takes no
 * picked time. A picked time the latest openings no longer offer is let go, so it is never sent stale.
 */
function OpeningsFold({
  slug,
  service,
  start,
  first,
  open,
  gone,
  onToggle,
  onPick,
}: {
  slug: string;
  service: string;
  start: string;
  first: string;
  open: boolean;
  /** Bumped when the server said the picked time went: read the openings again. */
  gone: number;
  onToggle: () => void;
  onPick: (start: string) => void;
}) {
  const openings = trpc.booking.publicOpenings.useQuery(
    { slug, serviceName: service },
    { enabled: !!slug, staleTime: 60_000, retry: false }
  );
  const refetch = useRef(openings.refetch);
  refetch.current = openings.refetch;
  useEffect(() => {
    if (gone) void refetch.current();
  }, [gone]);
  const zone = openings.data?.timeZone ?? "";
  const starts = openings.data?.starts ?? [];
  useEffect(() => {
    if (start && openings.data !== undefined && !starts.includes(start))
      onPick("");
  });
  const days = zone ? openingDays(starts, zone) : [];
  if (!days.length) return null;
  let viewerZone = "";
  try {
    viewerZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    // no zone to compare: say nothing about it
  }
  return (
    <Fold
      label="Preferred time"
      summary={start ? openingLabel(start, zone) : "Any time"}
      open={open}
      onToggle={onToggle}
    >
      <Chips
        label="Preferred time"
        options={[{ value: "", label: "Any time" }]}
        value={start ? null : ""}
        onChange={() => onPick("")}
      />
      {days.map(day => (
        <div key={day.key}>
          <div className="tf-label pa-fold-note">
            <span>{day.label}</span>
          </div>
          <Chips
            label={`Times on ${day.label}`}
            options={day.starts}
            value={start || null}
            allowNone
            onChange={next => onPick(next ?? "")}
          />
        </div>
      ))}
      <p className="tf-hint pa-fold-note">
        A preferred time only: it holds nothing and there is no payment now.{" "}
        {first} confirms the date in your quote.
        {viewerZone && viewerZone !== zone
          ? ` Times are in ${zoneWords(zone)}.`
          : ""}
      </p>
    </Fold>
  );
}

/** The local preview of a chosen file, revoked when the thumbnail goes. */
function usePreview(photo: RequestPhoto): string {
  const file = photo.kind === "file" ? photo.file : null;
  const url = useMemo(
    () =>
      file && typeof URL.createObjectURL === "function"
        ? URL.createObjectURL(file)
        : "",
    [file]
  );
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url]
  );
  return photo.kind === "work" ? photo.url : url;
}

function Thumb({
  photo,
  index,
  first,
  disabled,
  onRemove,
}: {
  photo: RequestPhoto;
  index: number;
  first: string;
  disabled: boolean;
  onRemove: () => void;
}) {
  const src = usePreview(photo);
  const where = isPlacement(photo);
  const what =
    photo.kind === "work"
      ? `${first}’s work: ${photo.alt}`
      : where
        ? `Photo ${index + 1} of where it goes`
        : `Photo ${index + 1}`;
  return (
    <div className="pa-thumb">
      {src ? <img src={src} alt={what} draggable={false} /> : null}
      {photo.kind === "work" ? (
        <span className="pa-thumb-tag" aria-hidden="true">
          {first}’s work
        </span>
      ) : where ? (
        <span className="pa-thumb-tag" aria-hidden="true">
          Placement
        </span>
      ) : null}
      <button
        type="button"
        className="pa-thumb-x"
        aria-label={`Remove ${what}`}
        disabled={disabled}
        onClick={onRemove}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

/** One quiet row that opens in place (style, placement, service). */
function Fold({
  label,
  summary,
  open,
  onToggle,
  children,
}: {
  label: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <div className={cx("pa-fold", open && "is-open")}>
      <button
        type="button"
        className="pa-fold-head"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
      >
        <span className="pa-fold-label">{label}</span>
        <span className="pa-fold-sum">{summary}</span>
        <Icon name={open ? "up" : "down"} size={18} />
      </button>
      <div id={id} hidden={!open}>
        {open ? children : null}
      </div>
    </div>
  );
}

/** The tile that opens the file picker, for inspiration or for where it goes. */
function AddPhotos({
  where,
  count,
  busy,
  onPick,
}: {
  where: boolean;
  count: number;
  busy: boolean;
  onPick: (files: FileList | null) => void;
}) {
  // one cap across both tiles: `count` is every photo on the request
  const full = count >= MAX_PHOTOS;
  const what = where ? "photos of where it goes" : "inspiration photos";
  return (
    <label
      className={cx("pa-add", where && "pa-add--where", full && "is-full")}
    >
      <input
        type="file"
        className="tf-sr"
        accept="image/*"
        multiple
        disabled={full || busy}
        aria-label={
          full
            ? `You have added ${MAX_PHOTOS} photos, the most a request can carry`
            : `Add ${what}`
        }
        onChange={e => {
          onPick(e.target.files);
          e.target.value = "";
        }}
      />
      {full ? null : <Icon name={where ? "pin" : "plus"} size={22} />}
      <span aria-hidden="true">
        {/* the count itself is the one above the tiles */}
        {full ? "Full" : where ? "Where it goes" : "Add ideas"}
      </span>
    </label>
  );
}

let photoSeq = 0;
const FOCUS: Record<Missing, string> = {
  idea: "idea",
  name: "name",
  email: "email",
  phone: "phone",
  dob: "day",
  terms: "terms",
};

function RequestForm({
  artist,
  prefill,
  busyRef,
  onSent,
}: {
  artist: RequestArtist;
  prefill?: RequestPrefill | null;
  busyRef: React.MutableRefObject<boolean>;
  onSent: (sent: SentRequest) => void;
}) {
  const { user, loading } = useAuth();
  const signedIn = !!user;
  const first = firstName(artist.displayName);
  const root = useRef<HTMLDivElement>(null);
  const termsId = useId();
  const [draft, setDraftState] = useState<RequestDraft>(() => {
    const d = readDraft(artist.slug);
    let next = d;
    const work = prefill?.work;
    if (
      work &&
      work.url &&
      !d.photos.some(p => p.kind === "work" && p.url === work.url) &&
      d.photos.length < MAX_PHOTOS
    )
      next = {
        ...next,
        photos: [
          { key: `w${++photoSeq}`, kind: "work", url: work.url, alt: work.alt },
          ...d.photos,
        ],
      };
    if (
      prefill?.service &&
      artist.services.some(s => s.name === prefill.service)
    )
      next = { ...next, service: prefill.service };
    return next;
  });
  const set = (patch: Partial<RequestDraft>) =>
    setDraftState(d => ({ ...d, ...patch }));
  useEffect(() => keepDraft(artist.slug, draft), [artist.slug, draft]);

  const [fold, setFold] = useState<
    "style" | "place" | "service" | "time" | null
  >(null);
  const [seen, setSeen] = useState<Partial<Record<Missing, boolean>>>({});
  const [photoError, setPhotoError] = useState("");
  const [error, setError] = useState("");
  // the refusal will not change by sending again, so the foot does not invite it
  const [final, setFinal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [nudge, setNudge] = useState(0);

  const uploadPublic = trpc.funnel.uploadPublicImage.useMutation();
  const upload = trpc.upload.uploadImage.useMutation();
  const submit = trpc.funnel.submitPublicBooking.useMutation();
  const consultation = trpc.consultations.create.useMutation();
  const utils = trpc.useUtils();
  // bumped when the server says a picked time went, so the openings are read again
  const [goneCount, setGoneCount] = useState(0);

  // the 18+ rule holds signed in too: an account with no birthday gives one, once
  const needsDob = accountNeedsDob(user);
  const left = missing(draft, signedIn, undefined, needsDob);
  const hint = sendHint(draft, left);
  const dob = dobState(draft);
  const ideaLength = draft.idea.trim().length;
  const ideas = draft.photos.filter(p => !isPlacement(p));
  const wheres = draft.photos.filter(isPlacement);

  function pick(files: FileList | null, where: boolean) {
    if (!files?.length) return;
    const room = Math.max(0, MAX_PHOTOS - draft.photos.length);
    const chosen = Array.from(files);
    const problem = chosen.map(photoProblem).find(Boolean);
    if (problem) {
      setPhotoError(problem);
      return;
    }
    const added: RequestPhoto[] = chosen
      .slice(0, room)
      .map(file => ({ key: `f${++photoSeq}`, kind: "file", file, where }));
    set({ photos: [...draft.photos, ...added] });
    const out = chosen.length - room;
    setPhotoError(
      out > 0
        ? `${MAX_PHOTOS} photos is the most a request can carry, so ${out} ${out === 1 ? "was" : "were"} left out.`
        : ""
    );
  }

  function focusField(name: string) {
    const el = root.current?.querySelector<HTMLElement>(
      name === "terms" ? ".pa-terms-check" : `[data-field="${name}"]`
    );
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: "center" });
  }
  function showMissing() {
    setSeen(s => ({ ...s, ...Object.fromEntries(left.map(k => [k, true])) }));
    setNudge(n => n + 1);
    if (left[0]) focusField(FOCUS[left[0]]);
  }

  async function readFile(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () =>
        reject(
          new Error("A photo could not be read. Remove it and choose it again.")
        );
      reader.readAsDataURL(file);
    });
  }

  async function send() {
    if (busyRef.current || loading) return;
    if (left.length) {
      showMissing();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError("");
    setFinal(false);
    try {
      // photos go up at Send, one at a time; a photo already up is not sent twice on a retry
      const files = draft.photos.filter(p => p.kind === "file");
      const urls: string[] = [];
      const placementUrls: string[] = [];
      let n = 0;
      for (const photo of draft.photos) {
        if (photo.kind === "work") {
          urls.push(photo.url);
          continue;
        }
        n++;
        if (!photo.url) {
          setProgress(
            files.length > 1
              ? `Uploading photo ${n} of ${files.length}…`
              : "Uploading your photo…"
          );
          const base64 = await readFile(photo.file);
          const data = user
            ? await upload.mutateAsync({
                base64,
                filename: photo.file.name,
                contentType: photo.file.type,
                folder: "consultations",
              })
            : await uploadPublic.mutateAsync({
                base64,
                filename: photo.file.name,
                folder: "consultations",
              });
          if (!data?.url)
            throw new Error("A photo could not be uploaded. Please try again.");
          photo.url = data.url;
        }
        (photo.where ? placementUrls : urls).push(photo.url);
      }
      setProgress("Sending your request…");
      const shown = ideas[0] ?? wheres[0];
      const card = {
        idea: draft.idea.trim(),
        size: draft.size,
        when: draft.when,
        photo:
          shown?.kind === "work"
            ? shown.url
            : shown?.kind === "file"
              ? (shown.url ?? null)
              : null,
      };
      if (user) {
        const saved = await consultation.mutateAsync(
          consultationInput(draft, {
            artistId: artist.id,
            senderName: user.name,
            referenceUrls: urls,
            placementUrls,
            needsDob,
          })
        );
        if (!saved?.id || !saved.conversationId)
          throw new Error(
            "Your request could not be confirmed. Please try again."
          );
        void utils.conversations.invalidate();
        void utils.consultations.invalidate();
        // the date of birth is on the account now, so the boxes do not show again
        if (needsDob) void utils.auth.me.invalidate();
        void utils.messages.list.invalidate({
          conversationId: saved.conversationId,
        });
        dropDraft(artist.slug);
        onSent({
          ...card,
          sender: firstName(user.name || "You"),
          conversationId: saved.conversationId,
        });
      } else {
        const input = publicInput(draft, {
          slug: artist.slug,
          referenceUrls: urls,
          placementUrls,
        });
        const result = await submit.mutateAsync(input);
        if (
          !result?.success ||
          !result.leadId ||
          !result.conversationId ||
          !result.leadToken
        )
          throw new Error(
            "Your request could not be confirmed. Please try again."
          );
        dropDraft(artist.slug);
        onSent({
          ...card,
          sender: input.firstName,
          leadToken: result.leadToken,
          email: input.email,
          ...(result.emailAvailable === false ? { emailOff: true } : {}),
        });
      }
    } catch (e) {
      const closed = finalRefusal(e);
      if (openingGone(e)) {
        // the time went meanwhile: let it go and read the openings again
        set({ start: "" });
        setFold("time");
        setGoneCount(n => n + 1);
      }
      setFinal(!!closed);
      setError(
        closed ??
          (e instanceof Error && e.message
            ? readableError(e)
            : "Couldn’t send your request.")
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
      setProgress("");
    }
  }

  const dobBox = (
    part: "day" | "month" | "year",
    placeholder: string,
    label: string,
    next?: string,
    prev?: string
  ) => (
    <input
      className={cx(
        "tf-input pa-dob-box",
        seen.dob && dob.tone === "bad" && "is-bad"
      )}
      data-field={part}
      value={draft[part]}
      placeholder={placeholder}
      inputMode="numeric"
      autoComplete={
        part === "day"
          ? "bday-day"
          : part === "month"
            ? "bday-month"
            : "bday-year"
      }
      maxLength={part === "year" ? 4 : 2}
      aria-label={label}
      aria-describedby={`${termsId}-dob`}
      aria-invalid={dob.tone === "bad" ? true : undefined}
      onChange={e => {
        const v = dobInput(part, e.target.value);
        set({ [part]: v } as Partial<RequestDraft>);
        if (v.length === (part === "year" ? 4 : 2) && next) focusField(next);
      }}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Backspace" && !e.currentTarget.value && prev) {
          e.preventDefault();
          focusField(prev);
        }
      }}
      onBlur={() => part === "year" && setSeen(s => ({ ...s, dob: true }))}
    />
  );

  const dobField = (
    <fieldset className="tf-field pa-dob-field">
      <legend className="tf-label">
        <span>Date of birth</span>
      </legend>
      <div className="pa-dob">
        {dobBox("day", "DD", "Day of birth", "month")}
        {dobBox("month", "MM", "Month of birth", "year", "day")}
        {dobBox("year", "YYYY", "Year of birth", undefined, "month")}
      </div>
      <span
        id={`${termsId}-dob`}
        className={cx(
          "tf-hint",
          dob.tone === "good" && "tf-hint--good",
          dob.tone === "bad" && "tf-hint--bad"
        )}
        aria-live="polite"
      >
        {dob.text}
      </span>
    </fieldset>
  );

  const badName = seen.name && left.includes("name");
  const badEmail = seen.email && !validEmail(draft.email);
  const badPhone = seen.phone && !phoneOk(draft.phone);

  return (
    <div ref={root} className="pa-form">
      <fieldset className="pa-fieldset" disabled={busy}>
        <legend className="tf-sr">Your request to {artist.displayName}</legend>
        <TextField
          multiline
          rows={3}
          label="Your idea"
          data-field="idea"
          value={draft.idea}
          maxLength={MAX_IDEA}
          placeholder="What you would like, in a sentence or two"
          counter={
            ideaLength >= MIN_IDEA
              ? "Enough to go on"
              : `At least ${MIN_IDEA} characters`
          }
          tone={ideaLength >= MIN_IDEA ? "good" : seen.idea ? "bad" : undefined}
          onChange={idea => set({ idea })}
          onBlur={() => setSeen(s => ({ ...s, idea: true }))}
        />

        <div className="pa-group">
          <div className="tf-label">
            <span>Photos</span>
            <span>
              {draft.photos.length
                ? `${draft.photos.length} of ${MAX_PHOTOS}`
                : "Optional"}
            </span>
          </div>
          <div className="pa-photos">
            <AddPhotos
              where={false}
              count={draft.photos.length}
              busy={busy}
              onPick={files => pick(files, false)}
            />
            {ideas.map((photo, i) => (
              <Thumb
                key={photo.key}
                photo={photo}
                index={i}
                first={first}
                disabled={busy}
                onRemove={() =>
                  set({ photos: draft.photos.filter(p => p.key !== photo.key) })
                }
              />
            ))}
            <AddPhotos
              where
              count={draft.photos.length}
              busy={busy}
              onPick={files => pick(files, true)}
            />
            {wheres.map((photo, i) => (
              <Thumb
                key={photo.key}
                photo={photo}
                index={i}
                first={first}
                disabled={busy}
                onRemove={() =>
                  set({ photos: draft.photos.filter(p => p.key !== photo.key) })
                }
              />
            ))}
          </div>
          {photoError ? (
            <p className="tf-hint tf-hint--bad" role="alert">
              {photoError}
            </p>
          ) : (
            <p className="tf-hint">
              Up to {MAX_PHOTOS} photos, ideas and where it goes together. 10 MB
              each at most.
            </p>
          )}
        </div>

        <div className="pa-group">
          <div className="tf-label" id={`${termsId}-size`}>
            <span>Size</span>
          </div>
          <Chips
            label="Size"
            options={SIZES.map(s => ({
              value: s.value,
              label: s.label,
              sub: s.sub,
            }))}
            value={draft.size}
            onChange={size => size && set({ size })}
          />
          <p className="tf-hint">
            {first} confirms the size and price in a quote.
          </p>
        </div>

        <div className="pa-group">
          <div className="tf-label">
            <span>When</span>
          </div>
          <Chips
            label="When"
            options={WHEN}
            value={draft.when}
            onChange={when => when && set({ when })}
          />
        </div>

        <div className="pa-folds">
          {artist.services.length ? (
            <Fold
              label="Service"
              summary={draft.service || "Help me choose"}
              open={fold === "service"}
              onToggle={() =>
                setFold(f => (f === "service" ? null : "service"))
              }
            >
              <Chips
                label="Service"
                options={[
                  { value: "", label: "Help me choose" },
                  ...artist.services.map(s => ({
                    value: s.name,
                    label: s.name,
                  })),
                ]}
                value={draft.service}
                onChange={service => set({ service: service ?? "", start: "" })}
              />
              {draft.service &&
              artist.services.find(s => s.name === draft.service)
                ?.description ? (
                <p className="tf-hint pa-fold-note">
                  {
                    artist.services.find(s => s.name === draft.service)
                      ?.description
                  }
                </p>
              ) : null}
            </Fold>
          ) : null}
          {!signedIn && !loading && draft.service ? (
            <OpeningsFold
              slug={artist.slug}
              service={draft.service}
              start={draft.start}
              first={first}
              open={fold === "time"}
              gone={goneCount}
              onToggle={() => setFold(f => (f === "time" ? null : "time"))}
              onPick={start => set({ start })}
            />
          ) : null}
          <Fold
            label="Style"
            summary={draft.styles.join(", ")}
            open={fold === "style"}
            onToggle={() => setFold(f => (f === "style" ? null : "style"))}
          >
            <div role="group" aria-label="Style, pick any" className="tf-chips">
              {STYLES.map(style => (
                <button
                  key={style}
                  type="button"
                  className="tf-chip"
                  aria-pressed={draft.styles.includes(style)}
                  onClick={() =>
                    set({ styles: nextStyles(draft.styles, style) })
                  }
                >
                  {style}
                </button>
              ))}
            </div>
          </Fold>
          <Fold
            label="Placement"
            summary={draft.placement || "Add, if you know"}
            open={fold === "place"}
            onToggle={() => setFold(f => (f === "place" ? null : "place"))}
          >
            <Chips
              label="Placement, optional"
              options={PLACEMENTS}
              value={
                (draft.placement || null) as (typeof PLACEMENTS)[number] | null
              }
              allowNone
              onChange={placement => set({ placement: placement ?? "" })}
            />
          </Fold>
        </div>

        {signedIn ? (
          <div className="pa-group">
            <div className="tf-label">
              <span>Your details</span>
            </div>
            <div className="pa-known">
              <AvatarOrb name={user?.name} src={user?.avatar} size={40} />
              <span className="tf-grow">
                <span className="pa-known-name">
                  {user?.name || "Your account"}
                </span>
                {user?.email ? (
                  <span className="tf-sub pa-known-mail">{user.email}</span>
                ) : null}
              </span>
              <span className="tf-sub">Sending as you</span>
            </div>
            <p className="tf-hint">Your request stays with your account.</p>
            {needsDob ? (
              <>
                {dobField}
                <p className="tf-sub pa-privacy">
                  Tattoi keeps your date of birth on your account, so you only
                  add it once.
                </p>
              </>
            ) : null}
          </div>
        ) : (
          <>
            <h3 className="tf-h pa-details-title">Your details</h3>
            <TextField
              label="Name"
              data-field="name"
              value={draft.name}
              placeholder="First and last name"
              autoComplete="name"
              autoCapitalize="words"
              maxLength={120}
              tone={badName ? "bad" : undefined}
              hint={badName ? "Add your first and last name" : undefined}
              onChange={name => set({ name })}
              onBlur={() => setSeen(s => ({ ...s, name: true }))}
            />
            <TextField
              label="Email"
              data-field="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              maxLength={320}
              value={draft.email}
              placeholder="you@example.com"
              tone={badEmail ? "bad" : undefined}
              hint={
                badEmail
                  ? draft.email.trim()
                    ? "That email does not look right"
                    : "Add your email"
                  : `Where ${first} replies to you`
              }
              onChange={email => set({ email })}
              onBlur={() => setSeen(s => ({ ...s, email: true }))}
            />
            <TextField
              label="Phone (optional)"
              data-field="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              maxLength={24}
              value={draft.phone}
              placeholder="For example 0412 345 678"
              tone={
                badPhone ? "bad" : validPhone(draft.phone) ? "good" : undefined
              }
              hint={
                badPhone
                  ? "That phone number looks too short"
                  : `In case ${first} needs to reach you. You can leave it empty.`
              }
              onChange={phone =>
                set({ phone: phone.replace(/[^\d+ ()-]/g, "") })
              }
              onBlur={() => setSeen(s => ({ ...s, phone: true }))}
            />
            {dobField}
            <p className="tf-sub pa-privacy">
              Tattoi collects your contact details, date of birth, idea and
              photos to pass your request to {artist.displayName} and to confirm
              you are 18 or over.
            </p>
            <div className="pa-terms">
              <Check
                checked={draft.terms}
                labelledBy={termsId}
                onChange={terms => set({ terms })}
                className="pa-terms-check"
              />
              <p
                id={termsId}
                onClick={e => {
                  if ((e.target as Element).closest("a")) return;
                  set({ terms: !draft.terms });
                }}
              >
                <LegalConsent />
              </p>
            </div>
          </>
        )}
      </fieldset>

      <SheetFoot className="pa-send">
        {error ? (
          <p role="alert" className="pa-error">
            {final
              ? `${error} Your details are still here. Check the link with ${first}, or ask them how to book.`
              : `${error} Your details are still here, and sending again will not make a second request.`}
          </p>
        ) : null}
        <button
          type="button"
          key={nudge}
          className={cx("pa-send-hint", nudge > 0 && left.length && "is-nudge")}
          aria-live="polite"
          disabled={busy}
          onClick={() => (left.length ? showMissing() : undefined)}
        >
          <i
            className={cx(
              "tf-dot",
              left.length ? "tf-dot--waiting" : "tf-dot--paid"
            )}
            aria-hidden="true"
          />
          <span>{busy ? progress || "Sending your request…" : hint}</span>
        </button>
        <Button
          kind="primary"
          big
          icon="send"
          // aria-disabled, not disabled, while sending: the button keeps focus, and send() is guarded
          aria-disabled={left.length > 0 || busy || undefined}
          disabled={loading}
          className={cx(left.length > 0 && "is-waiting")}
          onClick={() => void send()}
        >
          {busy ? "Sending…" : `Send to ${first}`}
        </Button>
      </SheetFoot>
    </div>
  );
}
