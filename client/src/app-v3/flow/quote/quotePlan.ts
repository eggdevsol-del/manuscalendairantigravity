/* The Quote sheet's rules, without React: the artist's services, the service a request most likely
   wants, the suggested first sittings, the dates of every sitting, why a time is outside hours, the
   days of the "Other day" strip, the money and what is sent to sessionPlans.create.

   Every time here comes from the scheduling module, so it is judged on the artist's own clock against
   their working days, hours and breaks. A time the artist picks by hand outside those hours is allowed
   (the server asks for a confirmation per sitting, which sending gives), but a time that is taken or
   has passed never is. */
import {
  calculateBookingPaymentSplit,
  calculateTransactionFees,
  resolveDepositPercentage,
  type PaymentTier,
} from "@shared/fees";
import { outsideHoursKey } from "@shared/businessHours";
import { quoteOffer, type OfferRules } from "@shared/offerRules";
import {
  plainWords,
  requestSize,
  requestedServiceOf,
} from "@shared/requestDetails";
import { proposalMoney, type ProposalMoney } from "../money";
import {
  addDays,
  autoRhythm,
  checkSlot,
  checkStarts,
  dayHours,
  dayKeyOf,
  dayLabel,
  daySlots,
  durationLabel,
  freeSlots,
  instantAt,
  minuteOfDay,
  outOfHours,
  rhythmStarts,
  slotFits,
  timeLabel,
  type BusyRange,
  type Rhythm,
  type RhythmPlan,
  type ScheduleContext,
} from "../scheduling";

const MIN = 60000;
const DAY_MS = 86400000;
export const MAX_SITTINGS = 52;
/** How far the "Other day" strip looks ahead. */
export const STRIP_DAYS = 56;
/** Suggestions need this much notice. */
const LEAD_MINUTES = 60;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const many = (n: number, one: string, more: string) =>
  `${n} ${n === 1 ? one : more}`;

// ── Services ────────────────────────────────────────────────

/** A saved service, as the sheet uses it. Saved services have no id, so `index` is their place in the list. */
export interface QuoteService {
  index: number;
  name: string;
  minutes: number;
  priceCents: number;
  sittings: number;
}

/** The artist's saved services (artistSettings.services: JSON text, prices in dollars). Unnamed ones are left out. */
export function readQuoteServices(raw: unknown): QuoteService[] {
  let list = raw;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list.flatMap((item, index) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    const name = String(row.name ?? "").trim();
    if (!name) return [];
    const minutes = Math.round(Number(row.duration));
    const price = Number(row.price);
    const sittings = Math.round(Number(row.sittings));
    return [
      {
        index,
        name,
        minutes: minutes > 0 && minutes <= 1440 ? minutes : 60,
        priceCents:
          Number.isFinite(price) && price > 0 ? Math.round(price * 100) : 0,
        sittings: clamp(sittings || 1, 1, MAX_SITTINGS),
      },
    ];
  });
}

/** What a request says that points to a service. The names are the lead's own (funnel.getLead). */
export interface QuoteRequest {
  estimatedSize?: string | null;
  placement?: string | null;
  projectType?: string | null;
  /** The client's words, which end with the service they chose, if any (requestedServiceOf). */
  projectDescription?: string | null;
}

/**
 * The service a request most likely wants: the one the client chose by name, else the closest to the
 * size (and, on older requests, the sleeve named in the placement). Only a starting point the artist
 * can change: services carry no size of their own.
 */
export function serviceForRequest(
  services: readonly QuoteService[],
  request: QuoteRequest
): QuoteService | null {
  if (!services.length) return null;
  const asked = plainWords(requestedServiceOf(request.projectDescription));
  const chosen = asked && services.find(s => plainWords(s.name) === asked);
  if (chosen) return chosen;

  const size = requestSize(request.estimatedSize);
  const where = `${plainWords(request.placement)} ${plainWords(request.projectType)}`;
  const named = (test: (name: string) => boolean) =>
    services.find(s => test(plainWords(s.name)));
  const total = (s: QuoteService) => s.minutes * s.sittings;
  const several = services.filter(s => s.sittings > 1);
  const single = services.filter(s => s.sittings === 1);
  const shortest = [...single].sort((a, b) => a.minutes - b.minutes)[0];
  const longest = [...single].sort((a, b) => b.minutes - a.minutes)[0];
  const sleeve =
    size === "Full sleeve" || size === "Half sleeve"
      ? size
      : /full sleeve/.test(where)
        ? "Full sleeve"
        : /half sleeve/.test(where)
          ? "Half sleeve"
          : null;
  let found: QuoteService | undefined;
  if (sleeve) {
    const [own, other] =
      sleeve === "Full sleeve"
        ? [/full sleeve/, /half sleeve/]
        : [/half sleeve/, /full sleeve/];
    found =
      named(name => own.test(name)) ??
      named(name => /\bsleeve\b/.test(name) && !other.test(name));
    // no sleeve of that kind on the list: a full one starts from the most work, a half from the least
    // that still takes several sittings
    if (!found && (size === sleeve || !size)) {
      const byWork = [...several].sort((a, b) => total(b) - total(a));
      found =
        (sleeve === "Full sleeve" ? byWork[0] : byWork[byWork.length - 1]) ??
        longest;
    }
  }
  if (!found && size === "Extra large") found = several[0] ?? longest;
  if (!found && size === "Large")
    found = single.find(s => s.minutes >= 240) ?? longest;
  if (!found && (size === "Tiny" || size === "Small" || size === "Medium"))
    found = single.find(s => s.minutes >= 120 && s.minutes < 240) ?? shortest;
  return found ?? services[0];
}

// ── Times ───────────────────────────────────────────────────

/** Has the time passed or is it taken? Working hours are not asked about: a hand-picked time may be outside them. */
export function clearOfBookings(
  ctx: ScheduleContext,
  start: number,
  minutes: number
): boolean {
  // with no hours to judge by, checkSlot answers only "past", "taken" or "unset"
  const check = checkSlot({ ...ctx, workSchedule: null }, start, minutes);
  return check.ok || check.reason === "unset";
}

export interface Suggestions {
  starts: number[];
  /** Said when the day asked for has no room. */
  note: string | null;
}

/**
 * Three suggested first sittings, in date order, each on its own day. When a day is asked for (a
 * free slot on the calendar, or the day saved for the client), its free times come first.
 * `accept` narrows the times further: an offer's eligible dates, say.
 */
export function suggestStarts(
  ctx: ScheduleContext,
  minutes: number,
  options: {
    day?: string | null;
    count?: number;
    from?: number;
    accept?: (start: number) => boolean;
  } = {}
): Suggestions {
  const count = options.count ?? 3;
  const accept = options.accept ?? (() => true);
  const out: number[] = [];
  let note: string | null = null;
  const earliest = Math.max(Number(ctx.now) || 0, options.from ?? -Infinity);
  if (options.day) {
    let last = -Infinity;
    for (const slot of daySlots(ctx, options.day, minutes, {
      leadMinutes: LEAD_MINUTES,
    })) {
      if (out.length >= count) break;
      if (slot.start < earliest || !accept(slot.start)) continue;
      if (slot.start - last < Math.min(minutes, 120) * MIN) continue;
      out.push(slot.start);
      last = slot.start;
    }
    if (!out.length)
      note = `Nothing of ${durationLabel(minutes)} fits on ${dayLabel(
        dayStart(options.day, ctx),
        ctx.timeZone,
        ctx.now
      )}. These are the next free times`;
  }
  if (out.length < count) {
    const days = new Set(out.map(s => dayKeyOf(s, ctx.timeZone)));
    for (const slot of freeSlots(ctx, {
      minutes,
      limit: 40,
      perDay: 1,
      days: options.from ? 400 : 70,
      from: options.from,
      leadMinutes: LEAD_MINUTES,
    })) {
      if (out.length >= count) break;
      if (days.has(slot.dayKey) || !accept(slot.start)) continue;
      days.add(slot.dayKey);
      out.push(slot.start);
    }
  }
  return { starts: out.sort((a, b) => a - b), note };
}

/** Noon of a day key, for words about the day. */
const dayStart = (dayKey: string, ctx: ScheduleContext) =>
  dayHours(ctx.workSchedule, ctx.timeZone, dayKey).windows[0]?.start ??
  Date.parse(`${dayKey}T12:00:00Z`);

/** How the rhythm is chosen: the best fit, or one the artist asked for. */
export type RhythmChoice = "auto" | Rhythm;

/** One sitting carries "weekly", the frequency the composer always sent for a single date. */
export interface QuoteDates extends RhythmPlan {
  /** Indexes moved to another day (not only another time). */
  shifted: number[];
  /** True when every sitting starts at the first one's clock time. */
  sameTime: boolean;
}

/**
 * The dates of every sitting from the first. Best fit tries weekly, then every two weeks, then
 * monthly; a sitting that still clashes is moved to the next free time at least a day after the one
 * before (`adjusted`), and one with no free time left is in `clashes` and must not be sent.
 * `manual` is a first sitting picked by hand outside hours. Only that one may stay outside hours: the
 * rest were not picked, so they keep to the working hours like any other plan, each looked for from
 * the start of its rhythm day.
 */
export function planDates(
  ctx: ScheduleContext,
  first: number,
  count: number,
  minutes: number,
  choice: RhythmChoice,
  manual = false
): QuoteDates {
  const total = clamp(Math.round(count) || 1, 1, MAX_SITTINGS);
  const zone = ctx.timeZone;
  const finish = (plan: RhythmPlan): QuoteDates => {
    const clock = minuteOfDay(plan.starts[0], zone);
    const wanted = rhythmStarts(first, total, plan.rhythm, zone);
    return {
      ...plan,
      shifted: plan.adjusted.filter(
        i => dayKeyOf(plan.starts[i], zone) !== dayKeyOf(wanted[i], zone)
      ),
      sameTime: plan.starts.every(s => minuteOfDay(s, zone) === clock),
    };
  };
  if (total === 1)
    return finish({
      rhythm: "weekly",
      starts: [first],
      adjusted: [],
      clashes: [],
    });
  if (choice === "auto" && !manual)
    return finish(autoRhythm(ctx, first, total, minutes));
  const kinds: Rhythm[] =
    choice === "auto" ? ["weekly", "biweekly", "monthly"] : [choice];
  for (const rhythm of kinds) {
    const starts = rhythmStarts(first, total, rhythm, zone);
    // the first sitting is the artist's own pick; only the rest are judged here
    if (!checkStarts(ctx, starts, minutes).filter(i => i > 0).length)
      return finish({ rhythm, starts, adjusted: [], clashes: [] });
  }
  return finish(moveClashes(ctx, first, total, minutes, kinds[0], manual));
}

function withOthers(
  ctx: ScheduleContext,
  starts: readonly number[],
  i: number,
  minutes: number
): ScheduleContext {
  const others: BusyRange[] = starts
    .filter((_, j) => j !== i)
    .map(s => ({ start: s, end: s + minutes * MIN }));
  return { ...ctx, busy: [...(ctx.busy ?? []), ...others] };
}

function moveClashes(
  ctx: ScheduleContext,
  first: number,
  total: number,
  minutes: number,
  rhythm: Rhythm,
  wholeDay: boolean
): RhythmPlan {
  const zone = ctx.timeZone;
  const starts = rhythmStarts(first, total, rhythm, zone);
  const adjusted: number[] = [],
    clashes: number[] = [];
  const placed: BusyRange[] = [{ start: first, end: first + minutes * MIN }];
  for (let i = 1; i < total; i++) {
    const within = { ...ctx, busy: [...(ctx.busy ?? []), ...placed] };
    const previous = starts[i - 1];
    if (starts[i] <= previous || !slotFits(within, starts[i], minutes)) {
      // after a first sitting outside hours its clock time is no guide: look from the day's start
      const look = wholeDay
        ? instantAt(dayKeyOf(starts[i], zone), 0, zone)
        : starts[i];
      const [next] = freeSlots(within, {
        minutes,
        limit: 1,
        from: Math.max(look, previous + DAY_MS),
        leadMinutes: 0,
        days: 120,
      });
      if (next) {
        starts[i] = next.start;
        adjusted.push(i);
      } else clashes.push(i);
    }
    placed.push({ start: starts[i], end: starts[i] + minutes * MIN });
  }
  return { rhythm, starts, adjusted, clashes };
}

/** The sittings outside working hours, with the server's words for each. */
export function outsideHours(
  workSchedule: unknown,
  timeZone: string,
  starts: readonly number[],
  minutes: number
): { index: number; start: number; why: string }[] {
  return starts.flatMap((start, index) => {
    const why = outOfHours(workSchedule, timeZone, start, minutes);
    return why ? [{ index, start, why }] : [];
  });
}

/** "Wed 30 Dec ends 1 h after you close at 6:00 pm", or "Sun 3 Jan, you’re closed on Sundays". */
export function whyLine(
  start: number,
  why: string,
  timeZone: string,
  now: number
): string {
  const day = dayLabel(start, timeZone, now);
  if (/^You/.test(why)) return `${day}, y${why.slice(1)}`;
  // "Wednesday is a design day": the date already names the day
  if (/^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\b/.test(why))
    return `${day}${why.replace(/^\S+/, "")}`;
  return `${day} ${why.charAt(0).toLowerCase()}${why.slice(1)}`;
}

/** The one line shown above the slide bar when sittings fall outside hours. */
export function outsideSummary(
  issues: readonly { start: number; why: string }[],
  total: number,
  timeZone: string,
  now: number
): string | null {
  if (!issues.length) return null;
  const first = whyLine(issues[0].start, issues[0].why, timeZone, now);
  if (issues.length === 1) return first;
  return `${first}. The same goes for ${
    issues.length === total
      ? "every sitting"
      : many(issues.length - 1, "more sitting", "more sittings")
  }`;
}

/** The confirmation keys the server asks for, one per sitting outside hours: sending is the confirmation. */
export function outsideHoursKeys(
  workSchedule: unknown,
  timeZone: string,
  starts: readonly number[],
  minutes: number
): string[] {
  return outsideHours(workSchedule, timeZone, starts, minutes).map(o =>
    outsideHoursKey(new Date(o.start), new Date(o.start + minutes * MIN))
  );
}

export type StripState = "free" | "full" | "closed";

export interface StripDay {
  dayKey: string;
  state: StripState;
  /** Free starts for the sitting on that day. */
  slots: number[];
}

/** The days of the "Other day" strip, from today: free, full (open but no room) or closed. */
export function stripDays(
  ctx: ScheduleContext,
  minutes: number,
  days = STRIP_DAYS,
  accept: (start: number) => boolean = () => true
): StripDay[] {
  const today = dayKeyOf(ctx.now, ctx.timeZone);
  return Array.from({ length: days }, (_, i) => {
    const dayKey = addDays(today, i);
    const slots = daySlots(ctx, dayKey, minutes, { leadMinutes: LEAD_MINUTES })
      .map(s => s.start)
      .filter(accept);
    const open = dayHours(ctx.workSchedule, ctx.timeZone, dayKey).open;
    return {
      dayKey,
      slots,
      state: slots.length ? "free" : open ? "full" : "closed",
    };
  });
}

export type TimeCheck =
  | { ok: false; tone: "attention"; text: string }
  | { ok: true; outside: boolean; tone: "paid" | "waiting"; text: string };

/** What the artist is told about a time set by hand on the bar. */
export function checkHandTime(
  ctx: ScheduleContext,
  start: number,
  minutes: number
): TimeCheck {
  const check = checkSlot(ctx, start, minutes);
  const range = `${timeLabel(start, ctx.timeZone)} to ${timeLabel(start + minutes * MIN, ctx.timeZone)}`;
  if (check.ok)
    return {
      ok: true,
      outside: false,
      tone: "paid",
      text: `Inside your hours, ${range}`,
    };
  if (!clearOfBookings(ctx, start, minutes))
    return {
      ok: false,
      tone: "attention",
      text:
        start < Number(ctx.now)
          ? "That time has already passed"
          : `${range} is already booked. Pick another time`,
    };
  if (check.reason === "unset")
    return { ok: true, outside: false, tone: "waiting", text: check.message };
  return {
    ok: true,
    outside: true,
    tone: "waiting",
    text: `${check.message}. You can still send it`,
  };
}

// ── Money ───────────────────────────────────────────────────

/** The deposit percentage for this quote: fixed on a plan that fixes it, else the artist's own. */
export function quoteDepositPct(
  tier: PaymentTier,
  saved: number | null | undefined,
  chosen?: number | null
): number {
  return resolveDepositPercentage(tier, chosen ?? saved);
}

/** One sitting's deposit, as the shared split works it out. */
export function depositPerSitting(priceCents: number, pct: number): number {
  return calculateBookingPaymentSplit(priceCents, pct, "free", 1)
    .depositPerSittingCents;
}

export interface QuoteMoney extends ProposalMoney {
  /** The offer's discount or voucher credit, when one applies. */
  offerCents: number;
  /** "Promotion discount" or "Voucher credit". */
  offerLabel: string | null;
  /** The total before the offer. */
  originalCents: number;
  /** What reaches the artist from the deposit, after their plan's fee. */
  receiveCents: number;
  /** The plan's fee on the deposit. Zero on Pro and Studio. */
  artistFeeCents: number;
}

/**
 * The money of the quote, by the shared rules the server charges with. With an offer the plan is
 * repriced as the server reprices it (shared quoteOffer), and the booking fee is worked on the
 * deposit that is left.
 */
export function quoteMoney(input: {
  priceCents: number;
  sittings: number;
  tier: PaymentTier;
  depositPct: number;
  offer?: { rules: OfferRules; remainingValue: number } | null;
}): QuoteMoney {
  const n = clamp(Math.round(input.sittings) || 1, 1, MAX_SITTINGS);
  const base = proposalMoney({
    priceCents: input.priceCents,
    sittings: n,
    tier: input.tier,
    depositPercent: input.depositPct,
  });
  const plain = (deposit: number) => {
    const fees = calculateTransactionFees(deposit, input.tier);
    return {
      receiveCents: fees.artistPayoutCents,
      artistFeeCents: fees.artistFeeCents,
    };
  };
  if (!input.offer)
    return {
      ...base,
      offerCents: 0,
      offerLabel: null,
      originalCents: base.totalCents,
      ...plain(base.depositCents),
    };
  const each = depositPerSitting(input.priceCents, base.pct);
  let quoted: ReturnType<typeof quoteOffer>;
  try {
    quoted = quoteOffer(
      input.offer.rules,
      input.offer.remainingValue,
      Array.from({ length: n }, (_, i) => ({
        id: i + 1,
        estimateCents: input.priceCents,
        depositCents: each,
      }))
    );
  } catch {
    return {
      ...base,
      offerCents: 0,
      offerLabel: null,
      originalCents: base.totalCents,
      ...plain(base.depositCents),
    };
  }
  const deposit = quoted.depositTotalCents;
  const fees = calculateTransactionFees(deposit, input.tier);
  const left = quoted.totalEstimateCents - deposit;
  const onDay = Math.round(left / n);
  return {
    ...base,
    totalCents: quoted.totalEstimateCents,
    eachCents: Math.round(quoted.totalEstimateCents / n),
    depositCents: deposit,
    feeCents: fees.platformFeeCents,
    payTodayCents: fees.clientTotalCents,
    onDayCents: onDay,
    onDayFeeCents: calculateTransactionFees(onDay, input.tier).platformFeeCents,
    offerCents: quoted.amount,
    offerLabel:
      input.offer.rules.kind === "voucher"
        ? "Voucher credit"
        : "Promotion discount",
    originalCents: quoted.original,
    receiveCents: fees.artistPayoutCents,
    artistFeeCents: fees.artistFeeCents,
  };
}

// ── Sending ─────────────────────────────────────────────────

/** A request still waiting for a quote. Converted, lost and archived ones keep their status. */
export const leadAwaitsQuote = (status: unknown) =>
  status === "new" || status === "contacted" || status === "qualified";

/**
 * Did sessionPlans.create refuse because a sitting is taken? The server names what holds the time: a
 * booking ("This time is already booked."), a held move request, another client's quote or an offer to
 * the waitlist. Its other CONFLICT (an offer that already has a quote) is not about time.
 */
export function refusedAsTaken(error: unknown): boolean {
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message)
      : "";
  return /conflicts with an existing booking|reserved reschedule|already booked|held for a move request|held for another client|offered to someone on your waitlist/i.test(
    message
  );
}

/**
 * The quote's schedule with the server's busy time added (appointments.freeSlots): held move requests,
 * live offers and the connected calendar join the sittings the calendar shows, so every rule here
 * judges against what the server will check.
 */
export function withServerBusy(
  ctx: ScheduleContext,
  busy: readonly BusyRange[]
): ScheduleContext {
  return busy.length ? { ...ctx, busy: [...(ctx.busy ?? []), ...busy] } : ctx;
}

/**
 * Narrows `accept` to the starts the server returned, once it has answered. Before it answers, or if it
 * cannot, the rules here stand alone: the server checks the time again when the quote is sent.
 */
export function serverAccept(
  accept: ((start: number) => boolean) | undefined,
  allowed: ReadonlySet<number> | null
): ((start: number) => boolean) | undefined {
  if (!allowed) return accept;
  return start => allowed.has(start) && (!accept || accept(start));
}

/** What the artist is told when the server refused the times as taken. */
export function refusedNotice(
  starts: readonly number[],
  timeZone: string,
  now: number
): string {
  const when = (s: number) =>
    `${dayLabel(s, timeZone, now)} ${timeLabel(s, timeZone)}`;
  if (starts.length === 1)
    return `${when(starts[0])} is already taken, by a booking your calendar does not show yet. The quote now starts at your next free time`;
  return `One of ${starts.map(when).join(", ")} is already taken, by a booking your calendar does not show yet. The quote now uses your next free times`;
}

/** The sittings as sessionPlans.create takes them: one price and one deposit for every sitting. */
export function planSessions(
  starts: readonly number[],
  minutes: number,
  priceCents: number,
  depositPct: number
) {
  const deposit = depositPerSitting(priceCents, depositPct);
  return starts.map((start, i) => ({
    sessionIndex: i + 1,
    startsAt: new Date(start).toISOString(),
    durationMinutes: minutes,
    estimateCents: priceCents,
    depositCents: deposit,
  }));
}

/** The price bar's range and step in dollars, so the artist's usual price always sits on a step. */
export function priceRange(usualCents: number, nowCents: number) {
  const c = Math.max(0, Math.round(usualCents));
  const stepCents =
    c > 0 && c % 5000 === 0
      ? 5000
      : c % 1000 === 0
        ? 1000
        : c % 100 === 0
          ? 100
          : c % 50 === 0
            ? 50
            : 1;
  const step = stepCents / 100;
  const top = Math.max(
    2000,
    Math.ceil((Math.max(c, nowCents) * 2) / 50000) * 500
  );
  return { min: step, max: top, step };
}

/**
 * The plan's dates with the sittings the artist moved by hand put where they were moved. A moved
 * sitting stays only while it is free and clear of the plan's other sittings, in the artist's hours;
 * otherwise it goes back to its planned date. A moved sitting must stay between the sittings either
 * side of it, so the order the client reads is the order of the dates.
 */
export function withOverrides(
  ctx: ScheduleContext,
  planned: readonly number[],
  minutes: number,
  overrides: Readonly<Record<number, number>>
): { starts: number[]; moved: number[] } {
  const starts = [...planned];
  const moved: number[] = [];
  for (const [key, at] of Object.entries(overrides)) {
    const i = Number(key);
    if (!(i > 0 && i < starts.length) || !Number.isFinite(at)) continue;
    const trial = [...starts];
    trial[i] = at;
    const after = trial[i - 1] + minutes * MIN;
    const before = i < trial.length - 1 ? trial[i + 1] : Infinity;
    if (at < after || at + minutes * MIN > before) continue;
    if (!slotFits(withOthers(ctx, trial, i, minutes), at, minutes)) continue;
    starts[i] = at;
    moved.push(i);
  }
  return { starts, moved: moved.sort((a, b) => a - b) };
}
