import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarDays,
  CheckCircle2,
  Clock,
  MapPin,
  MessageCircle,
  X,
} from "lucide-react";
import { useSearch } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { SheetShell } from "@/components/ui/overlays/sheet-shell";
import {
  bookingDate,
  bookingTime,
  money,
  statusLabel,
} from "@/features/workspace/bookingPresentation";
import {
  ActionLink,
  Feedback,
  Row,
  Section,
  Status,
} from "../design/primitives";
import { projectTitle } from "../design/lockHome";
import { useNow } from "../design/LockParts";
import { SessionActions } from "./SessionActions";
import {
  Button,
  FlowScreen,
  Icon,
  IconButton,
  scheduling,
  useBack,
} from "../flow";
import { cx } from "../flow/cx";
import {
  DayView,
  TodayButton,
  useRiverScroll,
} from "../flow/calendar/CalendarRiver";
import { FillSheet } from "../flow/calendar/FillSheet";
import { openQuote } from "../flow/quote";
import { openSitting } from "../flow/sitting";
import { useLeadHost } from "../flow/sitting/sittingStore";
import {
  buildDay,
  chunkBase,
  chunkOf,
  chunksOfDay,
  dayStart,
  horizonOf,
  monthCaption,
  monthInRange,
  monthName,
  monthOf,
  type DayModel,
  type RiverSitting,
} from "../flow/calendar/riverDays";
import {
  useArtistHours,
  useCalendarChunks,
  useWaitlist,
} from "../flow/calendar/useRiverData";
import "../flow/calendar/calendar.css";

const FIRST = { from: -21, to: 63 };
const MORE = 28;
const LIMIT = 730;

/** The day a ?date= link asks for. A wall-clock value ("2026-12-16" or "2026-12-16T12:00") is that
 *  calendar day; a full instant ("2026-12-16T00:00:00.000Z") is the day it falls on for the artist. */
function linkedDay(raw: string | null, zone: string, now: number): string {
  if (raw && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/.test(raw))
    return raw.slice(0, 10);
  const t = raw ? Date.parse(raw) : NaN;
  return scheduling.dayKeyOf(Number.isFinite(t) ? t : now, zone);
}

/**
 * The Calendar: an endless river of days. Each working day shows its sittings as photos sized to
 * their length, the free time between them with what it could earn, and its breaks where they fall;
 * closed, past-empty, full and far-off days are one thin row. Scroll down for the future and up for
 * the past; more days load as you go, and the view never jumps while they do.
 *
 * Links: ?date= opens on that day, ?appointment= opens that booking once it has loaded, ?fill=1 opens
 * Fill this day for the opening day.
 */
export default function Calendar() {
  const { user } = useAuth();
  const search = useSearch();
  const back = useBack("/dashboard");
  const now = useNow();
  const hours = useArtistHours();
  const zone = hours.zone;
  const todayKey = scheduling.dayKeyOf(now, zone);
  const params = useRef(new URLSearchParams(search));

  // The opening day is fixed once the artist's zone is known; later address changes don't move it.
  const [openKey, setOpenKey] = useState<string | null>(null);
  useEffect(() => {
    if (openKey || !hours.ready) return;
    setOpenKey(linkedDay(params.current.get("date"), zone, Date.now()));
  }, [openKey, hours.ready, zone]);
  const anchorKey = openKey ?? linkedDay(params.current.get("date"), zone, now);
  const base = useMemo(() => chunkBase(anchorKey), [anchorKey]);
  const [range, setRange] = useState(FIRST);

  // a studio artist sees their own calendar first; the studio's other artists are one choice away
  const artistLike = user?.role === "artist" || user?.role === "admin";
  const studio = trpc.studios.getCurrentStudio.useQuery(undefined, {
    enabled: artistLike,
  });
  const members = trpc.studios.getStudioMembers.useQuery(
    { studioId: studio.data?.id ?? "" },
    { enabled: !!studio.data?.id }
  );
  const artists = useMemo(() => {
    const seen = new Map<string, string>();
    for (const m of members.data ?? [])
      if (m.status === "active" && !seen.has(m.user.id))
        seen.set(m.user.id, m.user.name || "Artist");
    return [...seen];
  }, [members.data]);
  const studioMode = artists.length > 1;
  const [artist, setArtist] = useState<string | null>(null);
  const viewing = studioMode ? (artist ?? user?.id ?? "") : (user?.id ?? "");
  // free time, rings and Fill are the signed-in artist's own: shown only on their own calendar
  const own = !studioMode || viewing === user?.id;

  const keys = useMemo(
    () =>
      Array.from({ length: range.to - range.from }, (_, i) =>
        scheduling.addDays(anchorKey, range.from + i)
      ),
    [anchorKey, range]
  );
  const chunks = useMemo(() => {
    const a = chunkOf(base, dayStart(keys[0], zone));
    const b = chunkOf(
      base,
      dayStart(scheduling.addDays(keys[keys.length - 1], 1), zone)
    );
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  }, [base, keys, zone]);
  const data = useCalendarChunks(base, chunks, {
    studioId: studioMode ? studio.data?.id : null,
  });
  const waitlist = useWaitlist(now);

  const shown = useMemo(
    () =>
      data.sittings.filter(s =>
        studioMode && viewing ? !s.artistId || s.artistId === viewing : true
      ),
    [data.sittings, studioMode, viewing]
  );
  const mine = useMemo(
    () => data.sittings.filter(s => !s.artistId || s.artistId === user?.id),
    [data.sittings, user?.id]
  );
  const byDay = useMemo(() => {
    const map = new Map<string, RiverSitting[]>();
    for (const s of shown) {
      const k = scheduling.dayKeyOf(s.start, zone);
      map.set(k, [...(map.get(k) ?? []), s]);
    }
    return map;
  }, [shown, zone]);
  const horizon = useMemo(
    () => horizonOf(todayKey, mine, zone),
    [todayKey, mine, zone]
  );
  const waitlistReady = !!waitlist.query.data || !!waitlist.query.error;
  const minute = Math.floor(now / 60000);

  /** A day as drawn, or null while what it needs is still loading. */
  const dayModel = useCallback(
    (key: string): DayModel | null => {
      if (!hours.ready) return null;
      if (own && !waitlistReady) return null;
      if (chunksOfDay(base, key, zone).some(i => !data.readyChunks.has(i)))
        return null;
      const from = dayStart(key, zone);
      const to = dayStart(scheduling.addDays(key, 1), zone);
      return buildDay({
        key,
        zone,
        now: minute * 60000,
        workSchedule: hours.workSchedule,
        services: hours.services,
        sittings: byDay.get(key) ?? [],
        busy: own ? data.busy.filter(b => b.start < to && b.end > from) : [],
        offers: own
          ? waitlist.offers.filter(o => o.start >= from && o.start < to)
          : [],
        own,
        horizon,
      });
    },
    [
      hours.ready,
      hours.workSchedule,
      hours.services,
      own,
      waitlistReady,
      base,
      zone,
      data.readyChunks,
      data.busy,
      byDay,
      waitlist.offers,
      horizon,
      minute,
    ]
  );
  const days = useMemo(
    () => keys.map(key => ({ key, model: dayModel(key) })),
    [keys, dayModel]
  );
  const placeholder = (key: string): DayModel => ({
    key,
    isToday: key === todayKey,
    past: key < todayKey,
    isMonday: new Date(`${key}T12:00:00Z`).getUTCDay() === 1,
    firstOfMonth: key.endsWith("-01"),
    kind: "off",
    open: false,
    thin: null,
    segments: [],
    bookedMinutes: 0,
    workMinutes: 0,
    cents: 0,
    freeMinutes: 0,
    worthCents: 0,
    blocks: [],
  });

  // ── Scrolling ─────────────────────────────────────────────
  const listRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLElement>(null);
  const full = useRef(0);
  const [compact, setCompact] = useState(false);
  const [month, setMonth] = useState(() => monthOf(anchorKey));
  const headHeight = useCallback(() => {
    const bar = barRef.current?.offsetHeight ?? 0;
    return compact ? bar : Math.max(bar, full.current);
  }, [compact]);
  const fullHeight = useCallback(() => {
    if (!compact || !full.current)
      full.current = Math.max(
        full.current,
        innerRef.current?.offsetHeight ?? 0
      );
    return full.current;
  }, [compact]);
  const growing = useRef({ up: false, down: false });
  useEffect(() => {
    growing.current = { up: false, down: false };
  }, [range]);
  const river = useRiverScroll({
    scroller: () => listRef.current?.closest<HTMLElement>(".tf-screen") ?? null,
    list: listRef,
    headHeight,
    fullHeight,
    openOn: anchorKey,
    todayKey,
    onMonth: setMonth,
    onCompact: setCompact,
    onNearTop: () => {
      if (growing.current.up || range.from <= -LIMIT) return;
      growing.current.up = true;
      setRange(r => ({ ...r, from: r.from - MORE }));
    },
    onNearBottom: () => {
      if (growing.current.down || range.to >= LIMIT) return;
      growing.current.down = true;
      setRange(r => ({ ...r, to: r.to + MORE }));
    },
  });
  const pendingToday = useRef(false);
  useEffect(() => {
    if (pendingToday.current && river.goTo(todayKey, false))
      pendingToday.current = false;
  });
  const toToday = () => {
    if (river.goTo(todayKey, true)) return;
    pendingToday.current = true;
    // today is outside the days drawn: draw out to it, then rest on it
    const offset = Math.round(
      (Date.parse(`${todayKey}T12:00:00Z`) -
        Date.parse(`${anchorKey}T12:00:00Z`)) /
        86400000
    );
    setRange(r => ({
      from: Math.min(r.from, offset - 14),
      to: Math.max(r.to, offset + 28),
    }));
  };

  // ── Sheets ────────────────────────────────────────────────
  const [inspect, setInspect] = useState<any>(null);
  const [fill, setFill] = useState<{
    key: string;
    start: number | null;
  } | null>(() =>
    params.current.get("fill") ? { key: "", start: null } : null
  );
  const fillKey = fill ? fill.key || anchorKey : null;

  // the Sitting sheet is drawn by the artist routes' SittingSheetHost; events from a connected
  // calendar, or a page with no host, keep the booking inspector
  const sittingHost = useLeadHost();
  const onSitting = useCallback(
    (s: RiverSitting) => {
      if (s.id > 0 && sittingHost != null) {
        openSitting({
          appointmentId: s.id,
          conversationId: s.conversationId,
          row: s.row,
          // a cancelled sitting's time is filled here, without leaving the calendar
          onFill: (start, key) => setFill({ key, start }),
        });
        return;
      }
      setInspect(s.row);
    },
    [sittingHost]
  );
  const onFill = useCallback((key: string, start: number) => {
    setFill({ key, start });
  }, []);

  // ?appointment= opens that booking once it has loaded
  const wanted = useRef(Number(params.current.get("appointment")) || 0);
  useEffect(() => {
    if (!wanted.current || sittingHost == null) return;
    const hit = data.sittings.find(s => s.id === wanted.current);
    if (!hit) return;
    wanted.current = 0;
    onSitting(hit);
  }, [data.sittings, onSitting, sittingHost]);

  const mineByDay = useMemo(() => {
    if (!fillKey) return [];
    return mine.filter(s => scheduling.dayKeyOf(s.start, zone) === fillKey);
  }, [mine, fillKey, zone]);
  const fillDay = useMemo(() => {
    if (!fillKey) return null;
    if (!hours.ready || !waitlistReady) return null;
    if (chunksOfDay(base, fillKey, zone).some(i => !data.readyChunks.has(i)))
      return null;
    const from = dayStart(fillKey, zone);
    const to = dayStart(scheduling.addDays(fillKey, 1), zone);
    return buildDay({
      key: fillKey,
      zone,
      now: minute * 60000,
      workSchedule: hours.workSchedule,
      services: hours.services,
      sittings: mineByDay,
      busy: data.busy.filter(b => b.start < to && b.end > from),
      offers: waitlist.offers.filter(o => o.start >= from && o.start < to),
      own: true,
      horizon,
    });
  }, [
    fillKey,
    hours.ready,
    hours.workSchedule,
    hours.services,
    waitlistReady,
    base,
    zone,
    data.readyChunks,
    data.busy,
    mineByDay,
    waitlist.offers,
    horizon,
    minute,
  ]);
  const fillOffers = useMemo(() => {
    if (!fillKey) return [];
    return waitlist.offers.filter(
      o => scheduling.dayKeyOf(o.start, zone) === fillKey
    );
  }, [waitlist.offers, fillKey, zone]);

  // a month's figure counts only when every day of it is drawn and loaded, never a part of it
  const loaded = (m: string) =>
    monthInRange(m, keys[0], keys[keys.length - 1]) &&
    days.filter(d => monthOf(d.key) === m).every(d => d.model);
  // quotes waiting for a deposit are the artist's own: counted apart, never as money
  const caption = monthCaption(
    month,
    shown,
    zone,
    todayKey,
    loaded(month),
    own ? data.busy : []
  );
  const error = data.error || hours.query.error || (own && waitlist.error);
  const tourDay = days.find(
    d =>
      d.key >= todayKey &&
      d.model?.segments.some(
        g => g.kind === "free" || (g.kind === "gap" && g.fill)
      )
  )?.key;

  return (
    <FlowScreen name="calendar" tourTitle="Calendar" restoreScroll={false}>
      <header
        className={cx(
          "tf-cal-head tf-cal-head--screen",
          compact && "is-compact"
        )}
        ref={barRef}
      >
        <div className="tf-cal-head-in" ref={innerRef}>
          <div className="tf-cal-head-bar">
            <IconButton icon="back" label="Back" glass onClick={back} />
            <span className="tf-cal-head-small" aria-hidden="true">
              {monthName(month)}
            </span>
            {studioMode ? (
              <label className="tf-cal-filter">
                <span className="tf-sr">Whose calendar</span>
                <select
                  value={viewing}
                  onChange={e => setArtist(e.target.value)}
                >
                  {artists.map(([id, name]) => (
                    <option key={id} value={id}>
                      {id === user?.id ? "You" : name}
                    </option>
                  ))}
                  <option value="">Everyone</option>
                </select>
                <span aria-hidden="true" className="tf-cal-filter-chev">
                  <Icon name="down" size={16} />
                </span>
              </label>
            ) : null}
          </div>
          <div className="tf-cal-head-big">
            <h1 className="tf-figure tf-cal-head-month" aria-live="polite">
              {monthName(month)}
            </h1>
            <p className="tf-figure-cap tf-cal-head-cap">{caption}</p>
          </div>
          {/* in the header, so it stays in sight however far the river scrolls */}
          {error ? (
            <div className="tf-cal-trouble" role="alert">
              <p>
                {hours.query.error
                  ? "Your working hours did not load, so free time is not shown."
                  : data.error
                    ? "Some of your bookings did not load."
                    : "Your waitlist did not load, so times already offered may show as free."}
              </p>
              <Button
                small
                onClick={() => {
                  if (hours.query.error) void hours.query.refetch();
                  if (data.error) data.refetch();
                  if (waitlist.error) void waitlist.query.refetch();
                }}
              >
                Try again
              </Button>
            </div>
          ) : data.heldError ? (
            <div className="tf-cal-trouble tf-cal-trouble--quiet" role="status">
              <p>
                Quotes and held times did not load, so some times may show as
                free.
              </p>
              <Button small onClick={() => data.refetch()}>
                Try again
              </Button>
            </div>
          ) : null}
        </div>
      </header>
      <div className="tf-cal-river" ref={listRef} aria-busy={data.loading}>
        {days.map(({ key, model }) => (
          <DayView
            key={key}
            day={model ?? placeholder(key)}
            loading={!model}
            zone={zone}
            now={key === todayKey ? now : 0}
            own={own}
            onSitting={onSitting}
            onFill={onFill}
            tourTarget={key === tourDay}
          />
        ))}
      </div>
      <TodayButton where={river.todayAt} onClick={toToday} />

      {fillKey ? (
        <FillSheet
          open={!!fill}
          onClose={() => setFill(null)}
          day={fillDay}
          dayKey={fillKey}
          start={fill?.start}
          zone={zone}
          now={now}
          services={hours.services}
          tier={hours.tier}
          depositPct={hours.depositPct}
          offers={fillOffers}
          waitlist={waitlist.rows}
          waitlistError={waitlist.error}
          onRetryWaitlist={() => waitlist.query.refetch()}
          sittings={mine}
          onBook={start => {
            setFill(null);
            openQuote({ day: fillKey, start });
          }}
          onOffered={() => waitlist.query.refetch()}
          onConflict={() => data.refetch()}
        />
      ) : null}
      <SheetShell
        isOpen={!!inspect}
        onClose={() => setInspect(null)}
        title="Booking"
      >
        {inspect ? (
          <BookingInspector
            appointment={inspect}
            // the river's clock; the booking's own only while the saved zone is not known
            zone={
              hours.query.data?.timeZone
                ? zone
                : scheduling.scheduleZone(inspect.timeZone)
            }
            onChange={data.refetch}
            onClose={() => setInspect(null)}
          />
        ) : null}
      </SheetShell>
    </FlowScreen>
  );
}

/** A connected calendar's event, or a sitting opened before the Sitting sheet's host is in place. */
function BookingInspector({
  appointment: a,
  zone,
  onClose,
  onChange,
}: {
  appointment: any;
  /** The clock its times are read on. */
  zone: string;
  onChange: () => unknown;
  onClose: () => void;
}) {
  const summary = trpc.projects.summary.useQuery(
    { conversationId: a.conversationId || 0 },
    { enabled: !!a.conversationId }
  );
  const forms = summary.data?.forms.filter(f => f.appointmentId === a.id) || [];
  const session = summary.data?.sessions.find(s => s.id === a.id);
  const external =
    a.id < 0 ||
    a.isExternal ||
    a.source === "google" ||
    a.source === "external" ||
    String(a.id).startsWith("google");
  return (
    <div className="v3-stack">
      <div className="v3-inline" style={{ justifyContent: "space-between" }}>
        <h2 className="v3-detail-title">
          {a.client?.name || a.clientName || a.title}
        </h2>
        <button
          type="button"
          className="v3-icon-button"
          onClick={onClose}
          aria-label="Close booking details"
        >
          <X />
        </button>
      </div>
      <p className="v3-muted">
        {projectTitle(a.projectName, a.title) ?? "Sitting"}
        {a.sessionIndex
          ? ` · Sitting ${a.sessionIndex}${a.sessionTotal ? ` of ${a.sessionTotal}` : ""}`
          : ""}
      </p>
      <div>
        <Status tone={a.status === "confirmed" ? "success" : "neutral"}>
          {external ? "External calendar" : statusLabel(a.status)}
        </Status>
      </div>
      <Row title={bookingDate(a.startTime, zone)} icon={<CalendarDays />} />
      <Row
        title={`${bookingTime(a.startTime, zone)}–${bookingTime(a.endTime, zone)}`}
        icon={<Clock />}
      />
      {summary.data?.location && (
        <Row title={summary.data.location} icon={<MapPin />} />
      )}
      <Feedback error={summary.error} onRetry={() => summary.refetch()} />
      {session && (
        <>
          <Row
            title={
              session.paidCents > 0 ? "Payment received" : "Payment outstanding"
            }
            icon={session.paidCents > 0 ? <CheckCircle2 /> : undefined}
          />
          {forms.map(f => (
            <Row
              key={f.id}
              title={f.title}
              detail={
                f.status === "signed"
                  ? "Signed"
                  : f.status === "pending"
                    ? "Awaiting signature"
                    : statusLabel(f.status)
              }
              icon={f.status === "signed" ? <CheckCircle2 /> : undefined}
            />
          ))}
          <Section title="Balance">
            <h3 className="v3-detail-title">{money(session.remainingCents)}</h3>
          </Section>
        </>
      )}
      {a.conversationId ? (
        <>
          <ActionLink href={`/chat/${a.conversationId}`}>
            <MessageCircle />
            Message {a.client?.name || a.clientName || "client"}
          </ActionLink>
          <ActionLink
            href={`/projects/${a.conversationId}?session=${a.id}`}
            tone="primary"
          >
            Open booking
          </ActionLink>
        </>
      ) : null}
      {!external && !a.conversationId && (
        <SessionActions
          session={{
            id: a.id,
            startsAt: a.startTime,
            endsAt: a.endTime,
            timeZone: zone,
            status: a.status,
            remainingCents: a.remainingBalanceCents || 0,
            sessionPlanId: a.sessionPlanId,
          }}
          onChange={() => {
            onChange();
            onClose();
          }}
        />
      )}
      {external && (
        <p className="v3-muted">Manage this event in its original calendar.</p>
      )}
    </div>
  );
}
