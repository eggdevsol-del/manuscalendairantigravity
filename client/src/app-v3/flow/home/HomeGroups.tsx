import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Link } from "wouter";
import { getAssetUrl } from "@/lib/assets";
import { trpc } from "@/lib/trpc";
import { Button, StatusDot, StatusLine, type Tone } from "../controls";
import { cx } from "../cx";
import { Icon, type IconName } from "../icons";
import { Money } from "../Figure";
import { formatAud, formatAudShort } from "../money";
import { prefersReducedMotion } from "../motion";
import { AvatarOrb, hueOf } from "../Ring";
import {
  MINI_PX_PER_MINUTE,
  fmtDuration,
  sittingHref,
  liveRequest,
  moveNeeds,
  type HomeSitting,
  type MiniDay,
  type MoveAsk,
  type MoveNeed,
  type Need,
  type QuoteCard,
} from "./homeData";
import { fmtDate } from "./zoneTime";
import { scheduleZone } from "../scheduling";
import { payoutMoney } from "../money/payoutMoney";
import { openQuote } from "../quote";
import { nb, type Load } from "./HomeTop";
import { RemindForms } from "../sitting/RemindForms";
import { LinkTracker, SendAgain } from "../thread/SendAgain";
import { trackRequest } from "../thread/requestTracker";
import { usePractice } from "@/features/practice/PracticeContext";

export type GroupId =
  | "needs"
  | "calendar"
  | "messages"
  | "money"
  | "people"
  | "supplies";

export interface GroupProps {
  id: GroupId;
  icon: IconName;
  title: string;
  /** One line under the title, read without opening the group. */
  summary: string;
  tone?: Tone;
  count?: number;
  open: boolean;
  onToggle: (id: GroupId) => void;
  /** Where "Open" goes. A group without one has no foot. */
  href?: string;
  footnote?: string;
  load: Load;
  /** What is loading, for the waiting and failed lines: "your calendar". */
  what: string;
  onRetry?: () => void;
  children: ReactNode;
}

/**
 * One group of Home. It opens in place; its body is always in the page (so the height can ease) but
 * is inert while closed. While its data is on the way the group says so, and never "nothing here".
 */
export function Group({
  id,
  icon,
  title,
  summary,
  tone,
  count,
  open,
  onToggle,
  href,
  footnote,
  load,
  what,
  onRetry,
  children,
}: GroupProps) {
  const bodyId = `tf-home-group-${id}`;
  const ready = load === "ready";
  const line = ready
    ? summary
    : load === "loading"
      ? "Loading"
      : "Could not load";
  return (
    <section
      className={cx("tf-card tf-home-group", open && "is-open")}
      data-group={id}
    >
      <button
        type="button"
        className="tf-home-group-head"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => onToggle(id)}
      >
        <span className="tf-home-group-ico" aria-hidden="true">
          <Icon name={icon} size={20} />
        </span>
        <span className="tf-home-group-main">
          <span className="tf-home-group-title">{title}</span>
          <span className="tf-home-group-sum tf-clip">
            {ready && tone && !count ? <StatusDot tone={tone} /> : null}
            {line}
          </span>
        </span>
        {ready && count ? (
          <span className="tf-home-group-count">
            {tone ? <StatusDot tone={tone} /> : null}
            {count}
          </span>
        ) : null}
        <span className="tf-home-group-chev" aria-hidden="true">
          <Icon name="down" size={18} />
        </span>
      </button>
      <div
        className="tf-home-group-wrap"
        id={bodyId}
        role="region"
        aria-label={title}
        inert={!open}
      >
        <div className="tf-home-group-clip">
          <div className="tf-home-group-body">
            {load === "loading" ? (
              <p className="tf-home-line" role="status">
                Loading {what}.
              </p>
            ) : load === "error" ? (
              <div className="tf-home-trouble" role="alert">
                <p className="tf-home-line">
                  {what.charAt(0).toUpperCase() + what.slice(1)} did not load.
                </p>
                {onRetry ? (
                  <Button small onClick={onRetry}>
                    Try again
                  </Button>
                ) : null}
              </div>
            ) : (
              children
            )}
            {href ? (
              <div className="tf-home-group-foot">
                <span className="tf-cap tf-grow">{ready ? footnote : ""}</span>
                <Button small href={href} aria-label={`Open ${title}`}>
                  Open
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * The groups of Home: one open at a time, the rest dimmed. Opening one brings it into view once it
 * has grown.
 */
export function Groups({
  open,
  children,
}: {
  open: GroupId | null;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const reduced = prefersReducedMotion();
    const timer = setTimeout(
      () => {
        const target = box.current?.querySelector<HTMLElement>(
          `[data-group="${open}"]`
        );
        const screen = target?.closest<HTMLElement>(".tf-screen");
        if (!target || !screen || typeof screen.scrollBy !== "function") return;
        const a = screen.getBoundingClientRect();
        const b = target.getBoundingClientRect();
        const pad = 16;
        const over = b.bottom + pad - a.bottom;
        const room = b.top - a.top - pad;
        const by =
          over > 0
            ? Math.min(over, room)
            : b.top < a.top + pad
              ? b.top - a.top - pad
              : 0;
        if (by)
          screen.scrollBy({ top: by, behavior: reduced ? "auto" : "smooth" });
      },
      reduced ? 30 : 460
    );
    return () => clearTimeout(timer);
  }, [open]);
  return (
    <div ref={box} className={cx("tf-home-groups", open && "has-open")}>
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------- needs you */
interface NeedsBodyProps {
  needs: Need[];
  /** Set when only this many projects' forms were checked. */
  checkedProjects?: number;
  /** Open the sitting in the Sitting sheet in place of following its link. */
  onOpen?: (sitting: HomeSitting) => void;
  /**
   * Quotes from quoteCards: the ones that need the artist (a hold ending, a quote that lapsed) are
   * listed under the needs. Optional: without it Needs you is as before.
   */
  quotes?: QuoteCard[];
  /**
   * Clients waiting for an answer to a move they asked for (moveNeeds of reschedules.list). Left out,
   * Needs you reads reschedules.list itself; pass it when the group's count should include them.
   */
  moves?: MoveNeed[];
  /** The artist's saved zone. Left out, a sitting is read on the zone it was booked in. */
  zone?: string;
}

/** Whether this build's API has the move list (it always does; a stand-in API in a test may not). */
const canListMoves = () =>
  typeof (trpc as { reschedules?: { list?: { useQuery?: unknown } } })
    .reschedules?.list?.useQuery === "function";

export function NeedsBody(props: NeedsBodyProps) {
  if (props.moves === undefined && canListMoves())
    return <NeedsWithMoves {...props} />;
  return <NeedsList {...props} moves={props.moves ?? []} />;
}

/** reschedules.list read for Home, once a minute; never in practice, which has no live requests. */
function useMoveList(zone: string): MoveNeed[] {
  const practice = usePractice();
  const list = trpc.reschedules.list.useQuery(undefined, {
    enabled: !practice,
    refetchInterval: 60000,
  });
  return moveNeeds(list.data as MoveAsk[] | undefined, Date.now(), zone);
}
const noMoves = (): MoveNeed[] => [];

/**
 * The clients waiting for the artist's answer to a move they asked for, for Home. Read it once on the
 * screen that shows Needs you, then pass it to NeedsBody's `moves` and count it with needsTally in the
 * group's count, summary and tone and in the ring, so a waiting client never shows as "All clear".
 * Without the move list in this build's API (a stand-in API in a test) it is always empty.
 */
export const useMoveNeeds: (zone: string) => MoveNeed[] = canListMoves()
  ? useMoveList
  : noMoves;

/** Needs you with the clients' move requests read here. Practice has no live requests to read. */
function NeedsWithMoves(props: NeedsBodyProps) {
  const moves = useMoveList(scheduleZone(props.zone));
  return <NeedsList {...props} moves={moves} />;
}

function NeedsList({
  needs,
  checkedProjects,
  onOpen,
  quotes,
  moves,
  zone,
}: NeedsBodyProps & { moves: MoveNeed[] }) {
  const pressing = (quotes ?? []).filter(
    q => q.phase === "lapsed" || q.phase === "ending"
  );
  if (pressing.length)
    return (
      <>
        {needs.length || moves.length ? (
          <NeedsList
            needs={needs}
            checkedProjects={checkedProjects}
            onOpen={onOpen}
            moves={moves}
            zone={zone}
          />
        ) : null}
        <QuotesBody quotes={pressing} />
      </>
    );
  if (!needs.length && !moves.length && checkedProjects != null)
    return (
      <p className="tf-home-line">
        {`No one is late and no balance is overdue. Forms are checked for the next ${checkedProjects} projects.`}
      </p>
    );
  if (!needs.length && !moves.length)
    return (
      <p className="tf-home-line">
        <StatusLine tone="paid">
          Nothing needs you. No one is late, no balance is overdue and no forms
          are waiting.
        </StatusLine>
      </p>
    );
  return (
    <ul className="tf-home-needs">
      {needs.map(need => (
        <li className="tf-home-need" key={need.id}>
          <StatusDot tone={need.tone} />
          <div className="tf-home-need-main">
            <span className="tf-home-need-title">{nb(need.title)}</span>
            <span className="tf-home-need-detail">{nb(need.detail)}</span>
            {need.kind === "unpaid" ? (
              <LinkTracker
                tracker={needTracker(need, zone)}
                className="tf-home-need-detail"
              />
            ) : null}
          </div>
          {/* the server reminds only before the sitting starts */}
          {need.kind === "forms" && need.sitting.start > Date.now() ? (
            <div className="tf-need-acts">
              <OpenNeed need={need} onOpen={onOpen} zone={zone} />
              <NeedRemind need={need} />
            </div>
          ) : need.kind === "unpaid" && needTracker(need)?.canSendAgain ? (
            <NeedLink need={need} onOpen={onOpen} zone={zone} />
          ) : (
            <OpenNeed need={need} onOpen={onOpen} zone={zone} />
          )}
        </li>
      ))}
      {moves.map(move => (
        <li className="tf-home-need" key={move.id}>
          <StatusDot tone={move.tone} />
          <div className="tf-home-need-main">
            <span className="tf-home-need-title">{nb(move.title)}</span>
            <span className="tf-home-need-detail">{nb(move.detail)}</span>
          </div>
          {/* Agree and Decline are on the request's card in the conversation */}
          <Button
            small
            href={`/chat/${move.conversationId}`}
            aria-label={`Answer: ${move.title}`}
          >
            Answer
          </Button>
        </li>
      ))}
    </ul>
  );
}

/* ---------------------------------------------------------------- quotes waiting for a deposit */

/**
 * Quote postcards: each quote still waiting for its deposit, a hold that is ending, and a quote that
 * lapsed with "Send again" (the Quote sheet, opened on that client's conversation). Nothing here names
 * money. Empty: one calm line.
 */
export function QuotesBody({ quotes }: { quotes: QuoteCard[] }) {
  if (!quotes.length)
    return <p className="tf-home-line">No quotes are waiting for a deposit.</p>;
  return (
    <ul className="tf-home-needs" aria-label="Quotes waiting for a deposit">
      {quotes.map(q => (
        <li className="tf-home-need" key={`quote-${q.planId}`}>
          <StatusDot tone={q.tone ?? undefined} ring={!q.tone} />
          <div className="tf-home-need-main">
            <span className="tf-home-need-title">{nb(q.title)}</span>
            <span className="tf-home-need-detail">{nb(q.detail)}</span>
          </div>
          {q.phase === "lapsed" && q.conversationId ? (
            <Button
              small
              aria-label={`Send ${q.first} a new quote`}
              onClick={() =>
                openQuote({
                  conversationId: q.conversationId,
                  clientId: q.clientId,
                })
              }
            >
              Send again
            </Button>
          ) : q.conversationId ? (
            <Button
              small
              href={`/chat/${q.conversationId}`}
              aria-label={`Open: ${q.title}`}
            >
              Open
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * Remind them, from Needs you. A reminder already refreshes everything, but "All forms are signed"
 * means the forms summary this row came from is out of date, so it is read again and the row goes.
 */
function NeedRemind({ need }: { need: Need }) {
  const utils = trpc.useUtils();
  return (
    <RemindForms
      appointmentId={need.sitting.id}
      first={need.sitting.first}
      say="toast"
      small
      onChanged={() => void utils.projects.summary.invalidate()}
    />
  );
}

/**
 * Where the balance link of an owed sitting stands (sent, seen), read from its calendar row, so no
 * project is asked for it. Null when no live link is out.
 */
function needTracker(need: Need, zone?: string) {
  const link = liveRequest(need.sitting, Date.now());
  return link
    ? trackRequest(
        { pending: link },
        new Date(),
        zone ?? scheduleZone(need.sitting.timeZone)
      )
    : null;
}

/** Open, and Send again for a balance link that is out. A link is never sent again by itself. */
function NeedLink({
  need,
  onOpen,
  zone,
}: {
  need: Need;
  onOpen?: (sitting: HomeSitting) => void;
  zone?: string;
}) {
  const utils = trpc.useUtils();
  return (
    <div className="tf-need-acts">
      <OpenNeed need={need} onOpen={onOpen} zone={zone} />
      <SendAgain
        tracker={needTracker(need, zone)}
        first={need.sitting.first}
        noteClassName="tf-cap"
        onSent={() => void utils.appointments.getArtistCalendar.invalidate()}
      />
    </div>
  );
}

function OpenNeed({
  need,
  onOpen,
  zone,
}: {
  need: Need;
  onOpen?: (sitting: HomeSitting) => void;
  zone?: string;
}) {
  return (
    <Button
      small
      {...(onOpen
        ? { onClick: () => onOpen(need.sitting) }
        : {
            href: sittingHref(
              need.sitting,
              zone ?? scheduleZone(need.sitting.timeZone)
            ),
          })}
      aria-label={`Open: ${need.title}`}
    >
      Open
    </Button>
  );
}

/* ---------------------------------------------------------------- calendar: the next three days */
function MiniBlock({
  sitting: s,
  top,
  height,
}: {
  sitting: HomeSitting;
  top: number;
  height: number;
}) {
  const [failed, setFailed] = useState(false);
  const src = s.imageUrl && !failed ? getAssetUrl(s.imageUrl) : "";
  return (
    <span
      className={cx(
        "tf-home-mini-block",
        height < 34 && "is-short",
        s.status === "completed" && "is-done"
      )}
      style={{ top, height, "--hue": hueOf(s.name) } as CSSProperties}
    >
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
        />
      ) : null}
      <span className="tf-home-mini-name tf-clip">{s.first}</span>
    </span>
  );
}

/** Three days at 20 px an hour: each sitting is its photo, as tall as it is long. */
export function MiniCalendar({
  days,
  lo,
  hi,
  now,
}: {
  days: MiniDay[];
  lo: number;
  hi: number;
  now: number;
}) {
  const px = (minutes: number) => Math.round(minutes * MINI_PX_PER_MINUTE);
  const height = px(hi - lo);
  const minuteNow = (now - days[0].day) / 60000;
  return (
    <div
      className="tf-home-mini"
      style={{ "--mini-h": `${height}px` } as CSSProperties}
    >
      {days.map(d => {
        // the day itself, whatever the device's zone: its key is already on the artist's calendar
        const date = new Date(`${d.key}T12:00`);
        const long = date.toLocaleDateString("en-AU", {
          weekday: "long",
          day: "numeric",
          month: "long",
        });
        return (
          <Link
            key={d.key}
            href={`/calendar?date=${d.key}T12:00`}
            className={cx("tf-home-mini-day", d.isToday && "is-today")}
            aria-label={`${long}, ${d.words}. Open in the calendar`}
          >
            <span className="tf-home-mini-head" aria-hidden="true">
              <b>
                {d.isToday
                  ? "Today"
                  : date.toLocaleDateString("en-AU", { weekday: "short" })}
              </b>
              {d.isToday ? null : ` ${date.getDate()}`}
            </span>
            <span
              className={cx(
                "tf-home-mini-track",
                !d.open && !d.sittings.length && "is-closed"
              )}
              aria-hidden="true"
            >
              {!d.open && !d.sittings.length ? (
                <span className="tf-home-mini-off">{d.closed}</span>
              ) : null}
              {d.busy.map((b, i) => {
                const from = Math.max(lo, (b.start - d.day) / 60000);
                const to = Math.min(hi, (b.end - d.day) / 60000);
                return to - from >= 20 ? (
                  <span
                    key={`busy-${i}`}
                    className="tf-home-mini-busy"
                    style={{ top: px(from - lo), height: px(to - from) - 2 }}
                  >
                    {to - from >= 50 ? "Busy" : null}
                  </span>
                ) : null;
              })}
              {d.free.map(f => (
                <span
                  key={`free-${f.startMin}`}
                  className="tf-home-mini-free"
                  style={{
                    top: px(f.startMin - lo),
                    height: px(f.minutes) - 2,
                  }}
                >
                  {nb(`${fmtDuration(f.minutes)} free`)}
                </span>
              ))}
              {d.sittings.map(s => (
                <MiniBlock
                  key={s.id}
                  sitting={s}
                  top={px((s.start - d.day) / 60000 - lo)}
                  height={Math.max(18, px(s.minutes) - 2)}
                />
              ))}
              {d.isToday && minuteNow >= lo && minuteNow <= hi ? (
                <i
                  className="tf-home-mini-now"
                  style={{ top: px(minuteNow - lo) }}
                />
              ) : null}
            </span>
            <span className="tf-home-mini-sum tf-num" aria-hidden="true">
              {d.cents
                ? formatAudShort(d.cents)
                : d.sittings.length
                  ? "Booked"
                  : d.open
                    ? "Open"
                    : "\u00a0"}
            </span>
          </Link>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- messages */
export interface ThreadRow {
  id: number;
  name: string;
  avatar?: string | null;
  text: string;
  unread: number;
  /** "2 h", "Just now": when the last message came. */
  when: string;
}

export function MessagesBody({ threads }: { threads: ThreadRow[] }) {
  if (!threads.length)
    return (
      <p className="tf-home-line">
        No conversations yet. They start when a request arrives.
      </p>
    );
  return (
    <div className="tf-home-rows">
      {threads.map(t => (
        <Link
          key={t.id}
          href={`/chat/${t.id}`}
          className="tf-home-row"
          aria-label={`${t.name}${t.unread ? `, ${t.unread} unread` : ""}. ${t.text}`}
        >
          <AvatarOrb name={t.name} src={t.avatar} size={40} />
          <span className="tf-home-row-main">
            <span className="tf-home-row-title tf-clip">{t.name}</span>
            <span className="tf-home-row-sub tf-clip">{t.text}</span>
          </span>
          <span className="tf-home-row-trail">
            {t.unread ? <StatusDot tone="attention" /> : null}
            {t.when}
          </span>
        </Link>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- money */
function MoneyLine({
  tone,
  label,
  value,
  sub,
}: {
  tone?: Tone | "accent";
  label: string;
  value: ReactNode;
  sub?: ReactNode;
}) {
  return (
    <div className="tf-home-money">
      <span className="tf-home-money-label">
        <StatusDot tone={tone} />
        {label}
      </span>
      <span className="tf-home-money-side">
        <b className="tf-num">{value}</b>
        {sub ? <span className="tf-cap">{sub}</span> : null}
      </span>
    </div>
  );
}

export interface MoneyFacts {
  /** Net received since Monday; null while the earnings are loading or failed. */
  weekCents: number | null;
  weekLoad: Load;
  /** The next payout, when one is on its way. */
  payout: {
    cents: number;
    arrives: number | null;
    /** What the bank is paid in: Stripe pays a New Zealand account in NZ dollars. */
    currency?: string | null;
  } | null;
  /** Payouts are not set up yet. */
  payoutsOff: boolean;
  payoutLoad: Load;
  collectCents: number;
  /** "from Ava", "from 2 clients". */
  collectFrom: string;
  /** The artist's saved zone, for the day a payout arrives. */
  zone: string;
}

const waitingWords = (load: Load) =>
  load === "loading" ? "Loading" : "Not loaded";

export function MoneyBody({ facts }: { facts: MoneyFacts }) {
  return (
    <div className="tf-home-moneys">
      <MoneyLine
        tone="accent"
        label="Received this week"
        value={
          facts.weekCents != null ? (
            <Money cents={facts.weekCents} format={formatAud} />
          ) : (
            waitingWords(facts.weekLoad)
          )
        }
        sub={facts.weekCents != null ? "so far, after fees" : null}
      />
      <MoneyLine
        tone="paid"
        label="Pays out"
        value={
          facts.payoutLoad !== "ready" ? (
            waitingWords(facts.payoutLoad)
          ) : facts.payout ? (
            <Money
              cents={facts.payout.cents}
              format={cents => payoutMoney(cents, facts.payout?.currency)}
            />
          ) : facts.payoutsOff ? (
            <Link href="/bank-payouts">Set up payouts</Link>
          ) : (
            "Nothing waiting"
          )
        }
        sub={
          facts.payoutLoad === "ready" && facts.payout?.arrives != null
            ? `arrives ${fmtDate(facts.payout.arrives, facts.zone)}`
            : null
        }
      />
      <MoneyLine
        tone={facts.collectCents ? "waiting" : "paid"}
        label="Still to collect"
        value={
          facts.collectCents ? (
            <Money cents={facts.collectCents} format={formatAud} />
          ) : (
            "All paid"
          )
        }
        sub={facts.collectCents ? facts.collectFrom : null}
      />
    </div>
  );
}

/* ---------------------------------------------------------------- people */
export interface PersonRow {
  id: string;
  name: string;
  avatar?: string | null;
  /** "Sitting 2 of 4, Tue 22 Dec". */
  sub: string;
  /** How close their next sitting is, 0 to 1. */
  near: number;
}

export function PeopleBody({ people }: { people: PersonRow[] }) {
  if (!people.length)
    return (
      <p className="tf-home-line">No one is booked in the next eight weeks.</p>
    );
  return (
    <div className="tf-home-rows">
      {people.map(p => (
        <Link
          key={p.id}
          href={`/clients?client=${encodeURIComponent(p.id)}`}
          className="tf-home-row"
          aria-label={`${p.name}, ${p.sub}. Open their card`}
        >
          <AvatarOrb
            name={p.name}
            src={p.avatar}
            size={44}
            ring={{ value: p.near }}
          />
          <span className="tf-home-row-main">
            <span className="tf-home-row-title tf-clip">{p.name}</span>
            <span className="tf-home-row-sub tf-clip">{p.sub}</span>
          </span>
          <span className="tf-home-row-trail">
            <Icon name="forward" size={18} />
          </span>
        </Link>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- supplies */
export interface SupplyRow {
  key: string;
  name: string;
  logo?: string | null;
  sub: string;
  href: string;
  /** A cart with items in it. */
  cart: boolean;
}

export function SuppliesBody({ rows }: { rows: SupplyRow[] }) {
  if (!rows.length)
    return (
      <p className="tf-home-line">
        No suppliers yet. Find one to restock from in Supplies.
      </p>
    );
  return (
    <div className="tf-home-rows">
      {rows.map(r => (
        <Link key={r.key} href={r.href} className="tf-home-row">
          <span className="tf-home-row-ico" aria-hidden="true">
            {r.logo ? (
              <img src={getAssetUrl(r.logo)} alt="" loading="lazy" />
            ) : (
              <Icon name={r.cart ? "wallet" : "box"} size={20} />
            )}
          </span>
          <span className="tf-home-row-main">
            <span className="tf-home-row-title tf-clip">{r.name}</span>
            <span className="tf-home-row-sub tf-clip">{r.sub}</span>
          </span>
          <span className="tf-home-row-trail">
            {r.cart ? <StatusDot tone="waiting" /> : null}
            <Icon name="forward" size={18} />
          </span>
        </Link>
      ))}
    </div>
  );
}
