import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { getAssetUrl } from "@/lib/assets";
import { useInboxRequests } from "@/features/chat/hooks/useInboxRequests";
import { requestRow, type RequestRow } from "@/features/chat/requestRow";
import {
  calculateTransactionFees,
  roundCents,
  type PaymentTier,
} from "@shared/fees";
import { savedKeys } from "../../design/calendarDays";
import { firstImage } from "../../design/lockHome";
import { useSavedDays } from "../../data/useSavedDays";
import { Button, Card, Chips, KV, StatusLine } from "../controls";
import { cx } from "../cx";
import { FillBar } from "../FillBar";
import { Figure, Money } from "../Figure";
import { Icon } from "../icons";
import { formatAud, formatAudShort } from "../money";
import { Postcard } from "../Photo";
import { AvatarOrb, hueOf } from "../Ring";
import { FlowSheet } from "../Sheet";
import { SlideBar, type SlideBarHandle } from "../SlideBar";
import type { QuoteRequest } from "../quote/quotePlan";
import { openQuote } from "../quote/quoteStore";
import * as scheduling from "../scheduling";
import { useConfirmed } from "../useConfirmed";
import { hasQuoteOpener, onQuote } from "./entryPoints";
import {
  dayShort,
  durNoWrap,
  fmtDuration,
  fullRange,
  offerWords,
  PICK_LEAD_MINUTES,
  type DayModel,
  type RiverOffer,
  type RiverSitting,
  type WaitlistRow,
} from "./riverDays";
import { useServerFreeTime, type NamedService } from "./useRiverData";
import "./calendar.css";

const HOUR = 3600000;
const MIN = 60000;

/**
 * The part of a free stretch that can be offered to the waitlist: an offer starts at least an hour
 * from now, on the day's half-hour marks, and leaves an hour or more. Null when nothing that long is left.
 */
export function offerableBlock<B extends DayModel["blocks"][number]>(
  block: B | null,
  now: number,
  zone: string,
  services: readonly NamedService[]
): B | null {
  if (!block) return null;
  const earliest = now + PICK_LEAD_MINUTES * MIN;
  if (block.start >= earliest) return block;
  const step = 30 * MIN;
  const start = block.start + Math.ceil((earliest - block.start) / step) * step;
  const minutes = Math.floor((block.end - start) / MIN);
  if (minutes < 60) return null;
  return {
    ...block,
    start,
    startMin: scheduling.minuteOfDay(start, zone),
    minutes,
    worthCents: scheduling.fillWorth(minutes, services),
  };
}

export interface FillSheetProps {
  open: boolean;
  onClose: () => void;
  /** The day, worked out on the artist's own calendar. Null while it loads. */
  day: DayModel | null;
  dayKey: string;
  /** The free time tapped. The longest free time of the day when left out. */
  start?: number | null;
  zone: string;
  now: number;
  services: readonly NamedService[];
  tier: PaymentTier;
  /** The deposit percentage for the artist's plan (shared/fees resolveDepositPercentage). */
  depositPct: number;
  /** Open waitlist offers on this day. */
  offers: readonly RiverOffer[];
  waitlist: readonly WaitlistRow[];
  /** waitlist.list failed: the waitlist is unknown, not empty. */
  waitlistError?: unknown;
  /** Read the waitlist again. */
  onRetryWaitlist?: () => unknown;
  /** The artist's loaded sittings, to tell who is already booked. */
  sittings: readonly RiverSitting[];
  /** Book someone directly, from this start. */
  onBook: (start: number) => void;
  /** An offer went out: read the waitlist again. */
  onOffered: () => unknown;
  /** The server says the time is taken: read the calendar again. */
  onConflict: () => unknown;
}

type Way = "wait" | "quote" | "last" | "book";

/**
 * Fill this day: what a free stretch is worth and the ways to fill it that the server can keep. Offer
 * it to someone on the waitlist, quote a request for this day, or book someone directly. An offer goes
 * to one person, or to several at once (waitlist.offerMany): each may accept, the first deposit books
 * the time and the others stay on the waitlist. An offer still open can be taken back
 * (waitlist.withdrawOffer), from one person or from everyone it went to.
 */
export function FillSheet(props: FillSheetProps) {
  return (
    <FlowSheet
      open={props.open}
      onClose={props.onClose}
      title={`Fill ${dayShort(props.dayKey)}`}
      tall
      className="tf-fill-sheet"
    >
      {props.open ? <FillBody {...props} key={props.dayKey} /> : null}
    </FlowSheet>
  );
}

function FillBody(p: FillSheetProps) {
  const { day, zone, now } = p;
  const blocks = day?.blocks ?? [];
  const [chosen, setChosen] = useState<number | null>(p.start ?? null);
  const block =
    blocks.find(b => chosen != null && chosen >= b.start && chosen < b.end) ??
    [...blocks].sort((a, b) => b.minutes - a.minutes)[0] ??
    null;
  const [way, setWay] = useState<Way | null>(null);
  // bumped when an offer is taken back: the server's free times are read again
  const [freshAt, setFreshAt] = useState(0);

  // every request still waiting for an answer: the public form's and signed-in clients', each once
  const inbox = useInboxRequests({
    enabled: !!block,
    refetchInterval: 30000,
    includeSeen: true,
  });
  const requests = useMemo(
    () =>
      inbox.requestItems
        .map(requestRow)
        // a signed-in client's request is quoted in their conversation
        .filter(r => !r.consultationId || r.conversationId),
    [inbox.requestItems]
  );

  const offerBlock = useMemo(
    () => offerableBlock(block, now, zone, p.services),
    [block, now, zone, p.services]
  );
  const people = useMemo(
    () => waitlistRows(p.waitlist, p.sittings, offerBlock, zone, now),
    [p.waitlist, p.sittings, offerBlock, zone, now]
  );
  const waitlistFailed = !!p.waitlistError;
  const canWait = !waitlistFailed && people.some(r => r.fits);
  // someone could take it, but it starts too soon for an offer to be worth sending
  const tooSoon =
    !waitlistFailed &&
    !!block &&
    !offerBlock &&
    waitlistRows(p.waitlist, p.sittings, block, zone, now).some(r => r.fits);

  const ways: Way[] = [];
  if (block && canWait) ways.push("wait");
  if (block && requests.length) ways.push("quote");
  if (block) ways.push("book");
  // a last-minute price, posted only when the artist sends it; needs the same lead time as an offer.
  // Last, so the way shown first is the one it always was. It is offered apart from the usual ways
  // (a quiet "Or post it" below them) and not counted among them: those fill the time with people
  // already asking, this posts it out.
  // (the practice preview answers waitlist.slotAudience and offerSlot from its own sample clients)
  if (block && offerBlock) ways.push("last");
  const current = way && ways.includes(way) ? way : (ways[0] ?? null);

  if (!day)
    return (
      <div className="tf-fill-body">
        <span className="tf-cal-wait tf-cal-wait--figure" aria-hidden="true" />
        <p className="tf-sub" role="status">
          Reading this day
        </p>
      </div>
    );

  const past = day.past;
  const free = day.freeMinutes;
  const n = ways.filter(w => w !== "last").length;
  const caption = past
    ? "This day has been and gone."
    : !day.open
      ? "Not a working day."
      : !free
        ? p.offers.length
          ? "The free time is on offer."
          : "Nothing left to fill on this day."
        : !blocks.length
          ? `${fmtDuration(free)} free, too short to offer.`
          : `${fmtDuration(free)} free. ${["", "One way", "Two ways", "Three ways"][n] ?? `${n} ways`} to fill it.`;

  return (
    <div className="tf-fill-body">
      <Figure caption={caption} long={false} as="p" className="tf-fill-figure">
        {free && !past && day.open ? (
          day.worthCents > 0 ? (
            <>
              <Money cents={day.worthCents} short format={formatAud} />
              <span className="tf-fill-unit"> open</span>
            </>
          ) : (
            <>
              {fmtDuration(free)}
              <span className="tf-fill-unit"> free</span>
            </>
          )
        ) : past || !day.open ? (
          "Closed"
        ) : (
          "Full"
        )}
      </Figure>

      {p.offers.map(o =>
        o.slot ? (
          <SlotOfferCard
            key={o.key}
            offer={o}
            zone={zone}
            now={now}
            onTakenBack={() => {
              setFreshAt(Date.now());
              void p.onOffered();
              void p.onConflict();
            }}
          />
        ) : (
          <OfferCard
            key={o.key}
            offer={o}
            zone={zone}
            now={now}
            waitlist={p.waitlist}
            onTakenBack={() => {
              setFreshAt(Date.now());
              void p.onOffered();
              void p.onConflict();
            }}
          />
        )
      )}

      {block && !past ? (
        blocks.length > 1 ? (
          <div className="tf-fill-which">
            <span className="tf-over" id="fill-which">
              Which time
            </span>
            <Chips
              label="Which time"
              value={block.start}
              onChange={v => v != null && setChosen(v)}
              options={blocks.map(b => ({
                value: b.start,
                label: scheduling.timeLabel(b.start, zone),
                sub: `${durNoWrap(b.minutes)}${b.worthCents ? `, ${formatAudShort(b.worthCents)}` : ""}`,
              }))}
            />
          </div>
        ) : (
          <p className="tf-fill-range">
            <Icon name="clock" size={16} />
            {fullRange(block.start, block.end, zone)}
          </p>
        )
      ) : null}

      {block && !past
        ? ways.map(w =>
            w === current ? (
              w === "wait" ? (
                <WaitlistCard
                  key={`wait${block.start}`}
                  {...p}
                  block={offerBlock ?? block}
                  people={people}
                  freshAt={freshAt}
                />
              ) : w === "last" && offerBlock ? (
                <LastMinuteCard
                  key={`last${offerBlock.start}`}
                  {...p}
                  block={offerBlock}
                  freshAt={freshAt}
                />
              ) : w === "quote" ? (
                <QuoteCard
                  key="quote"
                  dayKey={p.dayKey}
                  block={block}
                  requests={requests}
                />
              ) : (
                <Card key="book" className="tf-fill-card">
                  <CardHead
                    title="Book someone yourself"
                    sub={`Choose a client and a service, starting ${scheduling.whenLabel(block.start, zone, now)}.`}
                  />
                  <Button
                    big
                    kind="primary"
                    onClick={() => p.onBook(block.start)}
                  >
                    New booking
                  </Button>
                </Card>
              )
            ) : w === "last" ? (
              <Button
                key={w}
                kind="quiet"
                block
                aria-expanded={false}
                onClick={() => setWay(w)}
              >
                Or {WAY_WORDS[w]}
              </Button>
            ) : (
              <Card
                key={w}
                className="tf-fill-way"
                aria-expanded={false}
                onClick={() => setWay(w)}
              >
                <span className="tf-grow">Or: {WAY_WORDS[w]}</span>
                <Icon name="down" size={18} />
              </Card>
            )
          )
        : null}

      {block && !past && waitlistFailed ? (
        <p className="tf-fill-none" role="alert">
          <Icon name="alert" size={16} />
          <span>Your waitlist did not load.</span>
          <Button small onClick={() => void p.onRetryWaitlist?.()}>
            Try again
          </Button>
        </p>
      ) : block && !past && !canWait ? (
        <p className="tf-fill-none">
          <Icon name="clock" size={16} />
          <span>
            {tooSoon
              ? "This time starts too soon to offer. An offer needs at least an hour before the sitting begins."
              : p.waitlist.length
                ? "No one on your waitlist can take this time."
                : "No one is on your waitlist yet. Clients join it from their booking to hear about earlier times."}
          </span>
        </p>
      ) : null}
      {inbox.missing && block && !past ? (
        <p className="tf-fill-none" role="alert">
          <Icon name="alert" size={16} />
          <span>
            {requests.length
              ? "Some requests did not load."
              : "Requests did not load."}
          </span>
          <Button small onClick={() => void inbox.refetch()}>
            Try again
          </Button>
        </p>
      ) : null}
    </div>
  );
}

const WAY_WORDS: Record<Way, string> = {
  wait: "offer it to someone on your waitlist",
  quote: "quote a request for this day",
  last: "post it at a last-minute price",
  book: "book someone yourself",
};

function CardHead({
  title,
  sub,
  trail,
}: {
  title: string;
  sub?: string;
  trail?: ReactNode;
}) {
  return (
    <div className="tf-fill-head">
      <div className="tf-grow">
        <h3 className="tf-h">{title}</h3>
        {sub ? <p className="tf-sub tf-fill-head-sub">{sub}</p> : null}
      </div>
      {trail ?? null}
    </div>
  );
}

/* ---------------------------------------------------------------- an offer already out */

/** "Ana", "Ana and Ben", "Ana, Ben and Cy", or "5 people" past three. */
export function peopleWords(firsts: readonly string[]): string {
  if (firsts.length > 3) return `${firsts.length} people`;
  return firsts.length <= 2
    ? firsts.join(" and ")
    : `${firsts.slice(0, -1).join(", ")} and ${firsts[firsts.length - 1]}`;
}

/** What waitlist.list adds to an artist's row for offers sent to several people. */
type GroupedRow = WaitlistRow & { offerGroupId?: string | null };

interface TakeBack {
  /** Every open offer of one group, taken back in one call. */
  offerGroupId?: string;
  /** Otherwise these entries, one call each. */
  ids: number[];
  firsts: string[];
}

/**
 * How to take back the open offers of `people`: the whole group in one call when they were all sent
 * together, else one entry at a time (older single offers for the same time).
 */
export function takeBackOf(
  people: readonly { id: number; first: string }[],
  waitlist: readonly WaitlistRow[]
): TakeBack {
  const groups = new Set(
    people.map(
      x =>
        (waitlist.find(w => w.id === x.id) as GroupedRow | undefined)
          ?.offerGroupId ?? null
    )
  );
  const [only] = Array.from(groups);
  return {
    ...(people.length > 1 && groups.size === 1 && only
      ? { offerGroupId: only }
      : {}),
    ids: people.map(x => x.id),
    firsts: people.map(x => x.first),
  };
}

/** Someone accepted: the server keeps the time from everyone else while their deposit is unpaid. */
const heldWords = (firsts: readonly string[]) =>
  `Held for ${peopleWords(firsts)} while they pay. It is booked once the deposit is paid.`;

function OfferCard({
  offer: o,
  zone,
  now,
  waitlist,
  onTakenBack,
}: {
  offer: RiverOffer;
  zone: string;
  now: number;
  waitlist: readonly WaitlistRow[];
  /** An offer was taken back: the waitlist and the free times are read again. */
  onTakenBack: () => void;
}) {
  const words = offerWords(o, zone, now);
  const person = o.people[0];
  const conversation = waitlist.find(w => w.id === person?.id)?.conversationId;
  const taken = o.people.some(x => x.accepted);
  const open = o.people.filter(x => !x.accepted);
  const many = o.people.length > 1;
  const withdraw = trpc.waitlist.withdrawOffer.useMutation();
  const [refused, setRefused] = useState<string | null>(null);
  const [gone, setGone] = useState<number[]>([]);
  const back = useConfirmed<TakeBack>({
    run: async v => {
      if (v.offerGroupId)
        return withdraw.mutateAsync({ offerGroupId: v.offerGroupId });
      for (const id of v.ids) await withdraw.mutateAsync({ id });
      return null;
    },
    optimistic: v => {
      setRefused(null);
      setGone(v.ids);
      return () => setGone([]);
    },
    text: v => `Taking the offer back from ${peopleWords(v.firsts)}`,
    doneText: v =>
      `Offer taken back. ${peopleWords(v.firsts)} ${
        v.firsts.length === 1 ? "is" : "are"
      } still on your waitlist`,
    undoneText: "Offer kept",
    onDone: () => onTakenBack(),
    onError: error => {
      setGone([]);
      setRefused(
        String((error as { message?: unknown })?.message ?? "") ||
          "The offer could not be taken back. Try again."
      );
      onTakenBack();
    },
  });
  const left = open.filter(x => !gone.includes(x.id));
  return (
    <Card className="tf-fill-card tf-fill-open">
      <CardHead
        title={words.title}
        sub={`${scheduling.whenLabel(o.start, zone, now)}, ${fmtDuration(o.minutes)}`}
        trail={
          <StatusLine tone="waiting">{taken ? "Paying" : "Waiting"}</StatusLine>
        }
      />
      <p className="tf-sub tf-fill-note">
        {taken
          ? heldWords(o.people.filter(x => x.accepted).map(x => x.first))
          : `${o.expiresAt ? `The offer is open until ${scheduling.whenLabel(o.expiresAt, zone, now)}. ` : ""}The sitting is booked only if the deposit is paid. If the offer lapses, the time can be offered again.`}
      </p>
      {many ? (
        <p className="tf-sub tf-fill-note">
          {`Sent to ${o.people.length} people. The first deposit books it; the others stay on your waitlist.`}
        </p>
      ) : null}
      {refused ? (
        <p className="tf-sub tf-fill-note" role="alert">
          {refused}
        </p>
      ) : null}
      {left.length ? (
        <div className="tf-fill-takeback" role="group" aria-label="Take the offer back">
          {many
            ? left.map(x => (
                <Button
                  key={x.id}
                  small
                  disabled={back.pending}
                  aria-label={`Take the offer back from ${x.first}`}
                  onClick={() => back.confirm(takeBackOf([x], waitlist))}
                >
                  {`Take it back from ${x.first}`}
                </Button>
              ))
            : null}
          {left.length > 1 || !many ? (
            <Button
              small
              icon="undo"
              disabled={back.pending}
              aria-label={
                left.length > 1
                  ? `Take the offer back from all ${left.length} people`
                  : `Take the offer back from ${left[0].first}`
              }
              onClick={() => back.confirm(takeBackOf(left, waitlist))}
            >
              {left.length > 1 ? "Take it back from everyone" : "Take it back"}
            </Button>
          ) : null}
        </div>
      ) : null}
      {conversation && !many ? (
        <Button small href={`/chat/${conversation}`} icon="message">
          Message {person.first}
        </Button>
      ) : null}
    </Card>
  );
}

/* ---------------------------------------------------------------- the waitlist */

interface Person {
  row: WaitlistRow;
  name: string;
  first: string;
  fits: boolean;
  why: string | null;
  /** Their photo, when the server sends one. */
  photo: string | null;
  /** How long they have waited, for the ring around their photo. */
  waited: Waited | null;
  /** "Fine line · 2 h · Joined Thu 3 Dec": what they wait for and since when. */
  details: string | null;
}

/** What waitlist.list adds to a row; older entries have none of it. */
interface WaitlistDetails {
  serviceName?: string | null;
  durationHint?: number | null;
  createdAt?: string | null;
  avatar?: string | null;
  clientAvatar?: string | null;
}

interface Waited {
  /** 0 to 1: a full ring is eight weeks or more. */
  fraction: number;
  /** "waiting 3 weeks", said after their name. */
  words: string;
}

const DAY = 24 * HOUR;
const FULL_WAIT_DAYS = 56;

/** How long someone has been on the waitlist, from when they joined; null when that is not known. */
export function waitedFor(
  joined: string | null | undefined,
  now: number
): Waited | null {
  const at = joined ? Date.parse(joined) : NaN;
  if (!Number.isFinite(at)) return null;
  const days = Math.max(0, Math.floor((now - at) / DAY));
  const weeks = Math.floor(days / 7);
  const words =
    days < 1
      ? "joined today"
      : days < 14
        ? `waiting ${days} day${days === 1 ? "" : "s"}`
        : `waiting ${weeks} weeks`;
  return {
    fraction: Math.min(1, Math.max(0.03, days / FULL_WAIT_DAYS)),
    words,
  };
}

/** "Fine line · 2 h · Joined Thu 3 Dec"; null when the entry carries none of these. */
export function waitlistDetails(
  row: WaitlistDetails,
  zone: string,
  now: number
): string | null {
  const parts: string[] = [];
  const service = row.serviceName?.trim();
  if (service) parts.push(service);
  const minutes = Number(row.durationHint);
  if (Number.isFinite(minutes) && minutes > 0) parts.push(durNoWrap(minutes));
  const joined = row.createdAt ? Date.parse(row.createdAt) : NaN;
  if (Number.isFinite(joined)) {
    const day = scheduling.dayLabel(joined, zone, now);
    parts.push(
      `Joined ${/^(Today|Tomorrow|Yesterday)$/.test(day) ? day.toLowerCase() : day}`
    );
  }
  return parts.length ? parts.join(" · ") : null;
}

/** Everyone on the waitlist who could be offered this time, and why the others cannot. */
export function waitlistRows(
  rows: readonly WaitlistRow[],
  sittings: readonly RiverSitting[],
  block: { start: number } | null,
  zone: string,
  now: number
): Person[] {
  if (!block) return [];
  const day = scheduling.dayKeyOf(block.start, zone);
  const out: Person[] = [];
  for (const row of rows) {
    // accepted and cancelled entries cannot be offered again (the server refuses them)
    if (row.status === "accepted" || row.status === "cancelled") continue;
    // a last-minute slot offer is not someone on the waitlist
    if (row.source === "slot_offer") continue;
    const name = String(row.name || "Client");
    const first = name.trim().split(/\s+/)[0] || "Client";
    const held = sittings.filter(
      s =>
        row.conversationId &&
        s.conversationId === row.conversationId &&
        s.status !== "cancelled" &&
        s.end > now
    );
    const sooner = held
      .filter(s => s.start < block.start)
      .sort((a, b) => a.start - b.start)[0];
    let why: string | null = null;
    if (row.status === "offered" && !row.expired)
      why = "Already has an offer waiting";
    else if (held.some(s => scheduling.dayKeyOf(s.start, zone) === day))
      why = "Already booked this day";
    else if (sooner)
      why = `Already booked sooner, ${dayShort(scheduling.dayKeyOf(sooner.start, zone))}`;
    const more = row as WaitlistRow & WaitlistDetails;
    out.push({
      row,
      name,
      first,
      fits: !why,
      why,
      photo: more.clientAvatar ?? more.avatar ?? null,
      waited: waitedFor(more.createdAt, now),
      details: waitlistDetails(more, zone, now),
    });
  }
  return out.sort((a, b) => Number(b.fits) - Number(a.fits));
}

/** The most people one offer goes to (the server's cap). */
export const MAX_OFFER_PEOPLE = 20;

interface OfferVars {
  /** One person: waitlist.offer. Several: waitlist.offerMany, one group. */
  ids: number[];
  firsts: string[];
  startsAt: string;
  durationMinutes: number;
  estimateCents: number;
  depositCents: number;
}

/** Hours the offer stays open: up to three days, never past its own start, counted from the moment it is sent. */
function offerHours(startsAt: number, at: number): number {
  return Math.min(72, Math.max(1, Math.ceil((startsAt - at) / HOUR)));
}

function WaitlistCard(
  p: FillSheetProps & {
    block: DayModel["blocks"][number];
    people: Person[];
    /** Changes when an offer was taken back: the server's free times are read again. */
    freshAt?: number;
  }
) {
  const { block, zone, now } = p;
  const fitting = p.people.filter(r => r.fits);
  const [pickedId, setPickedId] = useState<number | null>(
    fitting.length === 1 ? fitting[0].row.id : null
  );
  // "Offer to several people": everyone ticked gets the same offer, as one group
  const [several, setSeveral] = useState(false);
  const [pickedIds, setPickedIds] = useState<number[]>([]);
  const picks = several
    ? fitting.filter(r => pickedIds.includes(r.row.id))
    : fitting.filter(r => r.row.id === pickedId);
  const picked = picks[0] ?? null;
  const [skippedNote, setSkippedNote] = useState<string | null>(null);

  // what to offer: a saved service that fits this free time, or the free time itself at the rate
  const options = useMemo(() => {
    const list: {
      id: string;
      label: string;
      minutes: number;
      cents: number;
    }[] = [];
    p.services.forEach((s, i) => {
      if (s.duration >= 15 && s.duration <= block.minutes && s.price > 0)
        list.push({
          id: `s${i}`,
          label: s.name,
          minutes: Math.round(s.duration),
          cents: roundCents(s.price * 100),
        });
    });
    const whole = Math.min(1440, block.minutes);
    const worth = scheduling.fillWorth(whole, p.services);
    if (worth >= 100 && !list.some(o => o.minutes === whole))
      list.push({
        id: "gap",
        label: "All of it",
        minutes: whole,
        cents: worth,
      });
    return list;
  }, [p.services, block.minutes]);
  const [optionId, setOptionId] = useState<string | null>(null);
  const option = options.find(o => o.id === optionId) ?? options[0] ?? null;
  const [prices, setPrices] = useState<Record<string, number>>({});
  const estimate = option ? (prices[option.id] ?? option.cents) : 0;
  const deposit = roundCents((estimate * p.depositPct) / 100);
  const clientPays = calculateTransactionFees(deposit, p.tier).clientTotalCents;
  const expiresAt = Math.min(
    block.start,
    now + offerHours(block.start, now) * HOUR
  );

  // what the server holds over this time now: a booking, a held move request, another offer
  const minutes = option?.minutes ?? 0;
  const server = useServerFreeTime({
    from: block.start,
    to: Math.max(block.end, block.start + 15 * 60000),
    minutes: Math.max(15, minutes),
    enabled: minutes > 0,
  });
  const clash = useMemo(() => {
    const end = block.start + minutes * 60000;
    return (
      server.held.find(
        b =>
          Date.parse(String(b.start)) < end &&
          Date.parse(String(b.end)) > block.start
      ) ?? null
    );
  }, [server.held, block.start, minutes]);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    if (!p.freshAt) return;
    setRefused(null);
    void server.refetch();
    // read again only when an offer was taken back
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.freshAt]);
  const offer = trpc.waitlist.offer.useMutation();
  const offerMany = trpc.waitlist.offerMany.useMutation();
  const bar = useRef<SlideBarHandle>(null);
  const [sending, setSending] = useState<OfferVars | null>(null);
  const send = useConfirmed<OfferVars, { skipped?: unknown[] } | unknown>({
    run: v => {
      const terms = {
        startsAt: v.startsAt,
        durationMinutes: v.durationMinutes,
        estimateCents: v.estimateCents,
        depositCents: v.depositCents,
        expiresInHours: offerHours(Date.parse(v.startsAt), Date.now()),
        confirmedOutsideHours: [],
        timeZone: zone,
      };
      return v.ids.length === 1
        ? offer.mutateAsync({ id: v.ids[0], ...terms })
        : offerMany.mutateAsync({ ids: v.ids, ...terms });
    },
    optimistic: v => {
      setSkippedNote(null);
      setSending(v);
      return () => setSending(null);
    },
    text: v =>
      `Offering ${scheduling.timeLabel(v.startsAt, zone)} to ${peopleWords(v.firsts)}`,
    doneText: v => `Offered to ${peopleWords(v.firsts)}`,
    undoneText: "Not offered. Nothing was sent",
    onUndo: () => bar.current?.reset(),
    onError: error => {
      bar.current?.reset();
      const words = String((error as { message?: unknown })?.message ?? "");
      if (
        /already booked|held for a move request|held for another client|offered to someone on your waitlist/i.test(
          words
        )
      ) {
        // the server says what holds the time; the day and the free times are read again
        setRefused(words);
        void server.refetch();
        void p.onConflict();
      }
    },
    onDone: result => {
      const skipped = Array.isArray((result as { skipped?: unknown[] })?.skipped)
        ? (result as { skipped: unknown[] }).skipped.length
        : 0;
      if (skipped)
        setSkippedNote(
          `${skipped === 1 ? "One person" : `${skipped} people`} could not be sent it: they already have an offer open or have left your waitlist.`
        );
      setPickedIds([]);
      void Promise.resolve(p.onOffered()).finally(() => setSending(null));
    },
  });

  useEffect(() => {
    if (pickedId != null && !fitting.some(r => r.row.id === pickedId))
      setPickedId(null);
    if (pickedIds.some(id => !fitting.some(r => r.row.id === id)))
      setPickedIds(ids => ids.filter(id => fitting.some(r => r.row.id === id)));
  }, [fitting, pickedId, pickedIds]);

  if (sending)
    return (
      <Card className="tf-fill-card tf-fill-open">
        <CardHead
          title={`Offering it to ${peopleWords(sending.firsts)}`}
          sub={`${scheduling.whenLabel(sending.startsAt, zone, now)}, ${fmtDuration(sending.durationMinutes)}`}
          trail={
            <StatusLine tone="waiting">
              {send.state === "held" ? "In a moment" : "Sending"}
            </StatusLine>
          }
        />
        <p className="tf-sub tf-fill-note">
          {send.state === "held"
            ? "Nothing has been sent yet. Undo stops it."
            : "Sending the offer."}
        </p>
      </Card>
    );

  const ready =
    !!picked && !!option && deposit >= 100 && estimate >= 100 && !clash;
  const full = several && pickedIds.length >= MAX_OFFER_PEOPLE;
  const firsts = picks.map(r => r.first);
  return (
    <Card className="tf-fill-card tf-fill-wait">
      <CardHead
        title="Offer it to someone on your waitlist"
        sub={
          several
            ? "Everyone you tick gets the same offer. The first to pay the deposit books it; the others stay on your waitlist."
            : "One person at a time. They get a link to pay the deposit, and the sitting is booked once they do."
        }
      />
      {fitting.length > 1 ? (
        <Button
          small
          kind="quiet"
          aria-pressed={several}
          onClick={() => {
            setSeveral(on => !on);
            setPickedIds(pickedId != null ? [pickedId] : []);
          }}
        >
          {several ? "Offer to one person" : "Offer to several people"}
        </Button>
      ) : null}
      <div
        className="tf-fill-people"
        role={several ? "group" : "radiogroup"}
        aria-label={several ? "Who to offer it to, up to 20" : "Who to offer it to"}
      >
        {p.people.map(r => {
          const on = several
            ? pickedIds.includes(r.row.id)
            : r.row.id === pickedId;
          return (
            <button
              key={r.row.id}
              type="button"
              role={several ? "checkbox" : "radio"}
              aria-checked={on}
              disabled={!r.fits || (full && !on)}
              className={cx(
                "tf-fill-person",
                on && "is-on",
                !r.fits && "is-out"
              )}
              onClick={() =>
                several
                  ? setPickedIds(ids =>
                      ids.includes(r.row.id)
                        ? ids.filter(id => id !== r.row.id)
                        : [...ids, r.row.id]
                    )
                  : setPickedId(r.row.id)
              }
            >
              <AvatarOrb
                name={r.name}
                src={r.photo}
                hue={hueOf(r.name)}
                size={44}
                ring={
                  r.waited
                    ? {
                        value: r.waited.fraction,
                        tone: "waiting",
                        label: r.waited.words,
                      }
                    : undefined
                }
              />
              <span className="tf-fill-person-main">
                <span className="tf-fill-person-name">{r.name}</span>
                <span className="tf-fill-person-sub">
                  {r.why ?? (r.row.note?.trim() || "On your waitlist")}
                </span>
                {r.details ? (
                  <span className="tf-fill-person-sub">{r.details}</span>
                ) : null}
              </span>
              {r.fits ? (
                <span className="tf-fill-radio" aria-hidden="true" />
              ) : null}
            </button>
          );
        })}
      </div>
      {options.length ? (
        <>
          {options.length > 1 ? (
            <div className="tf-fill-which">
              <span className="tf-over">What to offer</span>
              <Chips
                label="What to offer"
                value={option?.id ?? null}
                onChange={v => v != null && setOptionId(v)}
                options={options.map(o => ({
                  value: o.id,
                  label: o.label,
                  sub: durNoWrap(o.minutes),
                }))}
              />
            </div>
          ) : null}
          {option ? (
            <FillBar
              label="Price"
              value={estimate}
              min={Math.max(
                1000,
                Math.round((option.cents * 0.5) / 1000) * 1000
              )}
              max={Math.max(
                2000,
                Math.round((option.cents * 1.5) / 1000) * 1000
              )}
              step={option.cents >= 20000 ? 5000 : 1000}
              format={formatAudShort}
              steps
              onChange={v => setPrices(x => ({ ...x, [option.id]: v }))}
            />
          ) : null}
          <div className="tf-fill-lines">
            <KV label="Deposit to hold it" value={formatAud(deposit)} />
            <KV
              label="They pay today, with the booking fee"
              value={formatAud(clientPays)}
            />
          </div>
          <p className="tf-sub tf-fill-note">
            {`${option && option.id !== "gap" ? `${option.label}, ` : ""}${fullRange(block.start, block.start + (option?.minutes ?? 0) * 60000, zone)}. `}
            The offer is open until {scheduling.whenLabel(expiresAt, zone, now)}
            . Nothing is charged unless they take it.
          </p>
          {skippedNote ? (
            <p className="tf-sub tf-fill-note" role="status">
              {skippedNote}
            </p>
          ) : null}
          {refused || clash ? (
            <p className="tf-sub tf-fill-note" role="alert">
              {refused && !clash
                ? refused
                : `${scheduling.busyLabel(clash!, zone, now)}, ${fullRange(
                    Date.parse(String(clash!.start)),
                    Date.parse(String(clash!.end)),
                    zone
                  )}. Choose a shorter offer or another time.`}
            </p>
          ) : null}
          <SlideBar
            ref={bar}
            label={
              picked
                ? `Slide to offer to ${peopleWords(firsts)}`
                : several
                  ? "Tick who to offer it to"
                  : "Choose who to offer it to"
            }
            disabled={!ready || send.pending}
            held={send.state === "held"}
            doneLabel="Offering in a moment"
            onConfirm={() =>
              picked && option
                ? send.confirm({
                    ids: picks.map(r => r.row.id),
                    firsts,
                    startsAt: new Date(block.start).toISOString(),
                    durationMinutes: option.minutes,
                    estimateCents: estimate,
                    depositCents: deposit,
                  })
                : { ok: false, quiet: true }
            }
          />
        </>
      ) : (
        <p className="tf-sub tf-fill-note">
          Add a price to one of your services in Settings, and it can be offered
          here.
        </p>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------- a last-minute time */

/** What can be offered in a free stretch: each priced service that fits, and the stretch itself. */
export function fillOptions(
  services: readonly NamedService[],
  blockMinutes: number
): { id: string; label: string; minutes: number; cents: number }[] {
  const list: { id: string; label: string; minutes: number; cents: number }[] =
    [];
  services.forEach((s, i) => {
    if (s.duration >= 15 && s.duration <= blockMinutes && s.price > 0)
      list.push({
        id: `s${i}`,
        label: s.name,
        minutes: Math.round(s.duration),
        cents: roundCents(s.price * 100),
      });
  });
  const whole = Math.min(1440, blockMinutes);
  const worth = scheduling.fillWorth(whole, services);
  if (worth >= 100 && !list.some(o => o.minutes === whole))
    list.push({ id: "gap", label: "All of it", minutes: whole, cents: worth });
  return list;
}

/** The lowest price a last-minute time may be posted at: half the usual price, in whole dollars. */
export function lastMinuteFloor(listCents: number): number {
  return Math.max(100, Math.ceil((listCents * 0.5) / 100) * 100);
}

/** Who a last-minute time goes to. */
type SlotAudience = "free" | "everyone";
const AUDIENCE_FILTERS: Record<SlotAudience, { hasUpcoming?: boolean }> = {
  free: { hasUpcoming: false },
  everyone: {},
};

interface SlotVars {
  startsAt: string;
  durationMinutes: number;
  serviceName: string | null;
  listEstimateCents: number;
  estimateCents: number;
  depositCents: number;
  audience: SlotAudience;
  count: number;
}

/**
 * Post the free time at a reduced price to the artist's own clients: by default the people with
 * nothing booked. The price slides down from the usual price (to half at most); the count is the
 * server's, checked again when it is sent. The first deposit paid books it; nothing goes out until the
 * artist slides to send.
 */
function LastMinuteCard(
  p: FillSheetProps & {
    block: DayModel["blocks"][number];
    freshAt?: number;
  }
) {
  const { block, zone, now } = p;
  const options = useMemo(
    () => fillOptions(p.services, block.minutes),
    [p.services, block.minutes]
  );
  const [optionId, setOptionId] = useState<string | null>(null);
  const option = options.find(o => o.id === optionId) ?? options[0] ?? null;
  const list = option?.cents ?? 0;
  const floor = lastMinuteFloor(list);
  const step = list >= 20000 ? 1000 : 500;
  const [prices, setPrices] = useState<Record<string, number>>({});
  const fallback = Math.max(floor, Math.round((list * 0.8) / step) * step);
  const price = option
    ? Math.min(list, Math.max(floor, prices[option.id] ?? fallback))
    : 0;
  const off = Math.max(0, list - price);
  const deposit = roundCents((price * p.depositPct) / 100);
  const clientPays = calculateTransactionFees(deposit, p.tier).clientTotalCents;
  const [audience, setAudience] = useState<SlotAudience>("free");
  const reach = trpc.waitlist.slotAudience.useQuery(AUDIENCE_FILTERS[audience]);
  const count = reach.data?.count ?? null;
  const max = reach.data?.max ?? 50;
  const expiresAt = Math.min(
    block.start,
    now + offerHours(block.start, now) * HOUR
  );

  // what the server holds over this time now
  const minutes = option?.minutes ?? 0;
  const server = useServerFreeTime({
    from: block.start,
    to: Math.max(block.end, block.start + 15 * 60000),
    minutes: Math.max(15, minutes),
    enabled: minutes > 0,
  });
  const clash = useMemo(() => {
    const end = block.start + minutes * 60000;
    return (
      server.held.find(
        b =>
          Date.parse(String(b.start)) < end &&
          Date.parse(String(b.end)) > block.start
      ) ?? null
    );
  }, [server.held, block.start, minutes]);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    if (!p.freshAt) return;
    setRefused(null);
    void server.refetch();
    // read again only when an offer was taken back
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.freshAt]);
  const offerSlot = trpc.waitlist.offerSlot.useMutation();
  const bar = useRef<SlideBarHandle>(null);
  const [sending, setSending] = useState<SlotVars | null>(null);
  const send = useConfirmed<SlotVars>({
    run: v =>
      offerSlot.mutateAsync({
        startsAt: v.startsAt,
        durationMinutes: v.durationMinutes,
        serviceName: v.serviceName,
        listEstimateCents: v.listEstimateCents,
        estimateCents: v.estimateCents,
        depositCents: v.depositCents,
        expiresInHours: offerHours(Date.parse(v.startsAt), Date.now()),
        audience: AUDIENCE_FILTERS[v.audience],
        expectedCount: v.count,
        confirmedOutsideHours: [],
        timeZone: zone,
      }),
    optimistic: v => {
      setRefused(null);
      setSending(v);
      return () => setSending(null);
    },
    text: v =>
      `Posting ${scheduling.timeLabel(v.startsAt, zone)} to ${v.count} ${v.count === 1 ? "person" : "people"}`,
    doneText: v =>
      `Posted to ${v.count} ${v.count === 1 ? "person" : "people"}`,
    undoneText: "Not posted. Nothing was sent",
    onUndo: () => bar.current?.reset(),
    onError: error => {
      bar.current?.reset();
      const words = String((error as { message?: unknown })?.message ?? "");
      setRefused(words || "The time could not be posted. Try again.");
      void reach.refetch();
      if (
        /already booked|held for a move request|held for another client|offered to someone on your waitlist/i.test(
          words
        )
      ) {
        void server.refetch();
        void p.onConflict();
      }
    },
    onDone: () => {
      void Promise.resolve(p.onOffered()).finally(() => setSending(null));
    },
  });

  if (sending)
    return (
      <Card className="tf-fill-card tf-fill-open">
        <CardHead
          title={`Posting it to ${sending.count} ${sending.count === 1 ? "person" : "people"}`}
          sub={`${scheduling.whenLabel(sending.startsAt, zone, now)}, ${fmtDuration(sending.durationMinutes)}`}
          trail={
            <StatusLine tone="waiting">
              {send.state === "held" ? "In a moment" : "Sending"}
            </StatusLine>
          }
        />
        <p className="tf-sub tf-fill-note">
          {send.state === "held"
            ? "Nothing has been sent yet. Undo stops it."
            : "Sending the time."}
        </p>
      </Card>
    );

  const tooMany = count != null && count > max;
  const ready =
    !!option &&
    price >= 100 &&
    deposit >= 100 &&
    count != null &&
    count > 0 &&
    !tooMany &&
    !clash &&
    !reach.isFetching;
  return (
    <Card className="tf-fill-card tf-fill-last">
      <CardHead
        title="Post it at a last-minute price"
        sub="Your own clients hear about it in their messages. The first to pay the deposit books it."
      />
      {options.length ? (
        <>
          {options.length > 1 ? (
            <div className="tf-fill-which">
              <span className="tf-over">What to post</span>
              <Chips
                label="What to post"
                value={option?.id ?? null}
                onChange={v => v != null && setOptionId(v)}
                options={options.map(o => ({
                  value: o.id,
                  label: o.label,
                  sub: durNoWrap(o.minutes),
                }))}
              />
            </div>
          ) : null}
          {option && list > floor ? (
            <FillBar
              label="Last-minute price"
              // the line under the bar names it: the words inside would run under the thumb
              hideLabel
              value={price}
              min={floor}
              max={list}
              step={step}
              format={formatAudShort}
              steps
              onChange={v => setPrices(x => ({ ...x, [option.id]: v }))}
            />
          ) : null}
          <div className="tf-fill-lines">
            <KV label="Usually" value={formatAud(list)} />
            <KV
              label="Last-minute price"
              value={
                off ? `${formatAud(price)}, ${formatAud(off)} off` : formatAud(price)
              }
            />
            <KV label="Deposit to hold it" value={formatAud(deposit)} />
            <KV
              label="They pay today, with the booking fee"
              value={formatAud(clientPays)}
            />
          </div>
          <div className="tf-fill-which">
            <span className="tf-over">Who hears about it</span>
            <Chips
              label="Who hears about it"
              value={audience}
              onChange={v => v != null && setAudience(v)}
              options={[
                { value: "free" as SlotAudience, label: "People with nothing booked" },
                { value: "everyone" as SlotAudience, label: "All your clients" },
              ]}
            />
          </div>
          <p className="tf-sub tf-fill-note" role="status">
            {reach.error
              ? "Who it would go to could not be read."
              : count == null
                ? "Counting who it would go to"
                : count === 0
                  ? "No one matches yet. Only clients you have a conversation with can hear about it."
                  : tooMany
                    ? `${count} people match. A last-minute time goes to ${max} at most, so choose people with nothing booked.`
                    : `Goes to ${count} ${count === 1 ? "person" : "people"}. People who turned offers off or are blocked are left out.`}
          </p>
          <p className="tf-sub tf-fill-note">
            {`${option && option.id !== "gap" ? `${option.label}, ` : ""}${fullRange(block.start, block.start + (option?.minutes ?? 0) * 60000, zone)}. `}
            Open until {scheduling.whenLabel(expiresAt, zone, now)}. Nothing is
            charged unless someone takes it.
          </p>
          {refused || clash ? (
            <p className="tf-sub tf-fill-note" role="alert">
              {refused && !clash
                ? refused
                : `${scheduling.busyLabel(clash!, zone, now)}, ${fullRange(
                    Date.parse(String(clash!.start)),
                    Date.parse(String(clash!.end)),
                    zone
                  )}. Choose a shorter time or another day.`}
            </p>
          ) : null}
          <SlideBar
            ref={bar}
            label={
              count
                ? `Slide to post to ${count} ${count === 1 ? "person" : "people"}`
                : "No one to post it to"
            }
            disabled={!ready || send.pending}
            held={send.state === "held"}
            doneLabel="Posting in a moment"
            onConfirm={() =>
              option && count
                ? send.confirm({
                    startsAt: new Date(block.start).toISOString(),
                    durationMinutes: option.minutes,
                    serviceName: option.id === "gap" ? null : option.label,
                    listEstimateCents: list,
                    estimateCents: price,
                    depositCents: deposit,
                    audience,
                    count,
                  })
                : { ok: false, quiet: true }
            }
          />
        </>
      ) : (
        <p className="tf-sub tf-fill-note">
          Add a price to one of your services in Settings, and it can be posted
          here.
        </p>
      )}
    </Card>
  );
}

/** A last-minute time already posted: how many it went to, the discount, and taking it back. */
function SlotOfferCard({
  offer: o,
  zone,
  now,
  onTakenBack,
}: {
  offer: RiverOffer;
  zone: string;
  now: number;
  onTakenBack: () => void;
}) {
  const words = offerWords(o, zone, now);
  const taker = o.people.find(x => x.accepted);
  const withdraw = trpc.waitlist.withdrawOffer.useMutation();
  const [refused, setRefused] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const group = o.slot?.offerGroupId ?? null;
  const count = o.slot?.count ?? 0;
  const open = Math.max(0, count - (o.slot?.paying ?? 0));
  const back = useConfirmed<string>({
    run: offerGroupId => withdraw.mutateAsync({ offerGroupId }),
    optimistic: () => {
      setRefused(null);
      setGone(true);
      return () => setGone(false);
    },
    text: () => "Taking the last-minute time back",
    doneText: () => "Taken back. No one else can book it",
    undoneText: "Kept",
    onDone: () => onTakenBack(),
    onError: error => {
      setGone(false);
      setRefused(
        String((error as { message?: unknown })?.message ?? "") ||
          "It could not be taken back. Try again."
      );
      onTakenBack();
    },
  });
  return (
    <Card className="tf-fill-card tf-fill-open">
      <CardHead
        title={words.title}
        sub={`${scheduling.whenLabel(o.start, zone, now)}, ${fmtDuration(o.minutes)}`}
        trail={
          <StatusLine tone="waiting">{taker ? "Paying" : "Posted"}</StatusLine>
        }
      />
      <p className="tf-sub tf-fill-note">
        {o.slot?.estimateCents
          ? `${formatAud(o.slot.estimateCents)}${o.slot.discountCents ? `, ${formatAud(o.slot.discountCents)} off the usual price` : ""}. `
          : ""}
        {taker
          ? heldWords([taker.first])
          : // the price and discount are named just before, so only when it is open until
            `${o.slot?.estimateCents && "open" in words ? words.open : words.sub}. The first deposit paid books it.`}
      </p>
      {refused ? (
        <p className="tf-sub tf-fill-note" role="alert">
          {refused}
        </p>
      ) : null}
      {group && open > 0 && !gone ? (
        <div className="tf-fill-takeback" role="group" aria-label="Take the time back">
          <Button
            small
            icon="undo"
            disabled={back.pending}
            aria-label={`Take the last-minute time back from ${open === 1 ? "1 person" : `all ${open} people`}`}
            onClick={() => back.confirm(group)}
          >
            Take it back
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

/* ---------------------------------------------------------------- requests */

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function QuoteCard({
  dayKey,
  block,
  requests,
}: {
  dayKey: string;
  block: DayModel["blocks"][number];
  requests: readonly RequestRow[];
}) {
  const [, go] = useLocation();
  const saved = useSavedDays();
  const direct = hasQuoteOpener();
  return (
    <Card className="tf-fill-card tf-fill-requests">
      <CardHead
        title="Quote a request for this day"
        sub={
          direct
            ? `Opens the quote with ${dayShort(dayKey)} already chosen.`
            : `Saves ${dayShort(dayKey)} for them and opens the request. Booking them offers this day first.`
        }
      />
      <div className="tf-hscroll tf-fill-postcards" role="list">
        {requests.slice(0, 3).map(lead => {
          const clientId = (lead.clientId as string | null | undefined) ?? null;
          const conversationId = lead.conversationId ?? null;
          const name = String(lead.clientName || "Client");
          const first = name.split(" ")[0];
          const img = firstImage(lead.referenceImages);
          const keys = savedKeys(clientId, conversationId);
          const isSaved = saved.get(keys) === dayKey;
          return (
            <div
              role="listitem"
              key={
                lead.consultationId
                  ? `consultation-${lead.id}`
                  : `lead-${lead.id}`
              }
            >
              <Postcard
                mini
                src={img ? getAssetUrl(img) : null}
                hue={hueOf(name)}
                name={first}
                sub={`${capital(String(lead.projectType || "Tattoo").replace(/-/g, " "))}${isSaved ? ", day saved" : lead.budgetLabel ? `, ${lead.budgetLabel}` : ""}`}
                label={`Quote ${first} for this day`}
                onClick={() => {
                  // a signed-in client's request has no lead: it goes with its own id and words
                  if (lead.consultationId && direct) {
                    openQuote({
                      conversationId,
                      clientId,
                      consultationId: lead.consultationId,
                      request: lead as QuoteRequest,
                      day: dayKey,
                      start: block.start,
                    });
                    return;
                  }
                  if (
                    !lead.consultationId &&
                    onQuote({
                      day: dayKey,
                      start: block.start,
                      minutes: block.minutes,
                      requestId: lead.id,
                      conversationId,
                      clientId,
                    })
                  )
                    return;
                  // remember the day, so the booking composer offers it when they are booked
                  void saved
                    .save(keys, dayKey)
                    .finally(() =>
                      go(
                        lead.consultationId
                          ? `/chat/${conversationId}?consultationId=${lead.consultationId}`
                          : `/lead/${lead.id}`
                      )
                    );
                }}
              />
            </div>
          );
        })}
      </div>
    </Card>
  );
}
