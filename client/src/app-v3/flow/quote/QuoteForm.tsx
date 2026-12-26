import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatInTimeZone } from "date-fns-tz";
import { PAYMENT_TIERS, resolvePaymentTier } from "@shared/fees";
import { offerEligibility } from "@shared/offerRules";
import { useAuth } from "@/_core/hooks/useAuth";
import { getAssetUrl } from "@/lib/assets";
import { isNativeApp } from "@/lib/platform";
import { trpc } from "@/lib/trpc";
import { useInboxRequests } from "@/features/chat/hooks/useInboxRequests";
import { requestRow, type RequestRow } from "@/features/chat/requestRow";
import {
  OFFER_FREQUENCIES,
  feasibleOfferFrequencies,
  type OfferFrequency,
} from "../../data/offerFrequencies";
import { useSavedDays } from "../../data/useSavedDays";
import { savedKeys } from "../../design/calendarDays";
import {
  Button,
  Card,
  Chip,
  Chips,
  Stepper,
  StatusLine,
  TextField,
} from "../controls";
import { cx } from "../cx";
import { FillBar } from "../FillBar";
import { timeOf } from "../home/homeData";
import { fmtAgo } from "../home/zoneTime";
import { Icon } from "../icons";
import { formatAud, formatAudShort } from "../money";
import { Photo, Postcard } from "../Photo";
import { ProposalPreview } from "../ProposalPreview";
import { AvatarOrb, hueOf } from "../Ring";
import {
  busyFromSittings,
  dayKeyOf,
  dayLabel,
  durationLabel,
  instantAt,
  rhythmLabel,
  scheduleZone,
  slotFits,
  timeLabel,
  type Rhythm,
  type ScheduleContext,
} from "../scheduling";
import { SheetFoot, useSheet } from "../Sheet";
import { DepositBar } from "../settings/DepositBar";
import { DEPOSIT_RANGE } from "../settings/depositExample";
import { SlideBar, type SlideBarHandle } from "../SlideBar";
import { readableError, useConfirmed } from "../useConfirmed";
import { CalendarPick } from "../calendar/CalendarPick";
import { DayPick, QuoteTimeContext } from "./DayPick";
import {
  FREE_SLOT_WINDOW_DAYS,
  useServerFreeTime,
} from "../calendar/useRiverData";
import {
  MAX_SITTINGS,
  clearOfBookings,
  many,
  outsideHours,
  outsideHoursKeys,
  outsideSummary,
  planDates,
  planSessions,
  leadAwaitsQuote,
  priceRange,
  quoteDepositPct,
  quoteMoney,
  readQuoteServices,
  refusedAsTaken,
  refusedNotice,
  serviceForRequest,
  suggestStarts,
  withOverrides,
  withServerBusy,
  type QuoteDates,
  type QuoteRequest,
  type QuoteService,
  type RhythmChoice,
} from "./quotePlan";
import { toast } from "../Toast";
import {
  openQuote,
  quoteStore,
  type QuoteDraft,
  type QuoteOpen,
} from "./quoteStore";
import "../settings/settings.css";
import "./quote.css";

const DAY_MS = 86400000;
/** How far ahead busy time is read: a weekly plan of 52 sittings runs a year. */
const AHEAD_DAYS = 400;

export interface QuoteFormProps extends QuoteOpen {
  /** "sheet" in the Quote sheet, which closes after the slide; "inline" inside another screen's sheet. */
  mode?: "sheet" | "inline";
  /** The server took the quote. */
  onSent?: (conversationId: number) => void;
  /** Close the sheet the form is in. */
  onClose?: () => void;
}

interface Sending {
  conversationId: number | null;
  clientId: string | null;
  leadId: number | null;
  /** The request's status when the quote was sent: only one still waiting for a quote is marked quoted. */
  leadStatus: string | null;
  /** A signed-in client's request this quote answers: it leaves the new requests once sent. */
  consultationId: number | null;
  first: string;
  input: {
    offerId?: number;
    serviceName: string;
    sessions: ReturnType<typeof planSessions>;
    scheduling: {
      frequency: "weekly" | "biweekly" | "monthly" | "consecutive";
      completedBy?: string;
      timeZone: string;
      autoScheduled: boolean;
    };
    confirmedOutsideHours: string[];
    /** The waiting quote this one replaces in the same step, when the artist chose to update it. */
    replacesPlanId?: number;
  };
  keys: string[];
  reopen: QuoteOpen;
}

type Row = Record<string, unknown>;
const firstOf = (name?: string | null) =>
  (name ?? "").trim().split(/\s+/)[0] || "";
const tidy = (value: unknown) => {
  const text = String(value ?? "")
    .replace(/[-_]+/g, " ")
    .trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
};

function useMinuteClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** Where an offer's dates begin: its first eligible month or its "from" date, never before now. */
function offerFrom(
  rules: { sittingMonths?: string[] | null; sittingFrom?: string | null },
  now: number,
  zone: string
): number {
  let from = now;
  if (rules.sittingMonths?.length) {
    const month = formatInTimeZone(now, zone, "yyyy-MM");
    const next = [...rules.sittingMonths].sort().find(m => m >= month);
    if (next && next > month) from = instantAt(`${next}-01`, 0, zone);
  }
  if (rules.sittingFrom && Date.parse(rules.sittingFrom) > from)
    from = Date.parse(rules.sittingFrom);
  return from;
}

/**
 * The Quote: one calm sheet, already filled in. The request (or who it is for), the proposal as the
 * client will see it, the service, the first sitting from the artist's next free times, the sittings
 * and their rhythm, the price and the deposit, and one slide to send. Sending is held for Undo and
 * goes through sessionPlans.create exactly as the booking composer did.
 *
 * Nothing here holds a date: a quote waits for the client's deposit and the dates stay free for
 * anyone until it is paid, which the sheet says plainly.
 */
export function QuoteForm({
  mode = "sheet",
  conversationId: givenConversation = null,
  leadId: givenLead = null,
  consultationId: givenConsultation = null,
  request = null,
  clientId: givenClient = null,
  day: givenDay = null,
  start: givenStart = null,
  offer = null,
  replacesPlanId = null,
  draft,
  notice,
  refused: givenRefused,
  onSent,
  onClose,
}: QuoteFormProps) {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const sheet = useSheet();
  const now = useMinuteClock();
  const native = isNativeApp();

  // who the quote is for: given, or picked here when the sheet was opened from a free slot
  const [leadId, setLeadId] = useState<number | null>(
    draft?.leadId ?? givenLead ?? null
  );
  const [pickedConversation, setPickedConversation] = useState<number | null>(
    draft?.conversationId ?? givenConversation ?? null
  );
  const [pickedClient, setPickedClient] = useState<string | null>(
    draft?.clientId ?? givenClient ?? null
  );
  // a signed-in client's request has no lead: it is picked by its own id and lives in their conversation
  const [consultationId, setConsultationId] = useState<number | null>(
    draft?.consultationId ?? givenConsultation ?? null
  );
  const free = !givenConversation && !givenLead && !givenClient;

  const settings = trpc.artistSettings.get.useQuery();
  const plan = trpc.billing.subscriptionStatus.useQuery();
  const lead = trpc.funnel.getLead.useQuery(
    { leadId: leadId ?? 0 },
    { enabled: !!leadId && leadId > 0, retry: false }
  );
  const conversationId =
    pickedConversation ??
    ((lead.data?.conversationId as number | null | undefined) || null);
  const conversation = trpc.conversations.getById.useQuery(
    conversationId || 0,
    { enabled: !!conversationId }
  );
  const picking = free && !leadId && !conversationId && !pickedClient;
  const clients = trpc.conversations.getClients.useQuery(undefined, {
    enabled: free,
  });
  // every request still waiting for an answer: the public form's and signed-in clients', each once
  const reading = free || !!givenConsultation;
  const inbox = useInboxRequests({ enabled: reading, includeSeen: true });
  const requests = useMemo(
    () => (reading ? inbox.requestItems.map(requestRow) : []),
    [reading, inbox.requestItems]
  );
  const [range] = useState(() => ({
    startDate: new Date(Date.now() - DAY_MS),
    endDate: new Date(Date.now() + AHEAD_DAYS * DAY_MS),
  }));
  const calendar = trpc.appointments.getArtistCalendar.useQuery(
    { artistId: user?.id ?? "", ...range },
    { enabled: !!user?.id }
  );
  const plans = trpc.sessionPlans.getByConversation.useQuery(
    { conversationId: conversationId || 0 },
    { enabled: !!conversationId }
  );

  const data = settings.data as Row | undefined;
  const zone = scheduleZone(data?.timeZone as string | null | undefined);
  const services = useMemo(
    () => readQuoteServices(data?.services),
    [data?.services]
  );
  const tier = plan.data
    ? resolvePaymentTier((plan.data as Row).tier as string)
    : resolvePaymentTier(data?.subscriptionTier as string | null);
  const locked = !PAYMENT_TIERS[tier].depositCustomisable;

  const pickedRow = clients.data?.find(
    (c: Row | null) => c && c.id === pickedClient
  ) as Row | undefined;
  const leadRow = lead.data as Row | undefined;
  const requestShown =
    leadRow ??
    (consultationId
      ? requests.find(r => r.consultationId === consultationId)
      : undefined);
  const other = (conversation.data as Row | undefined)?.otherUser as
    | Row
    | undefined;
  const clientId =
    ((conversation.data as Row | undefined)?.clientId as string | undefined) ||
    (leadRow?.clientId as string | undefined) ||
    pickedClient ||
    null;
  const name =
    (other?.name as string | undefined) ||
    (leadRow?.clientName as string | undefined) ||
    (pickedRow?.name as string | undefined) ||
    "";
  const first =
    firstOf(leadRow?.clientFirstName as string | undefined) ||
    firstOf(name) ||
    "your client";
  const avatar =
    (other?.avatar as string | undefined) ||
    (pickedRow?.avatar as string | undefined) ||
    null;
  const known = !!conversationId || !!clientId;
  const noConversation = !!leadRow && !conversationId;

  // a day saved for this client from "Fill this day" is where the first sitting is looked for
  const savedDays = useSavedDays();
  const keys = savedKeys(clientId, conversationId);
  const saved = savedDays.get(keys);
  const lookDay =
    givenDay ??
    (givenStart != null ? dayKeyOf(givenStart, zone) : null) ??
    saved ??
    null;

  // ── the draft ─────────────────────────────────────────────
  const [serviceIndex, setServiceIndex] = useState<number | null>(
    draft?.serviceIndex ?? null
  );
  const [count, setCount] = useState<number | null>(draft?.count ?? null);
  const [price, setPrice] = useState<number | null>(draft?.priceCents ?? null);
  const [depositChoice, setDepositChoice] = useState<number | null>(
    draft?.depositPct ?? null
  );
  const [depositLive, setDepositLive] = useState<number | null>(null);
  const [priceLive, setPriceLive] = useState(false);
  const [rhythm, setRhythm] = useState<RhythmChoice>(draft?.rhythm ?? "auto");
  const [offerRhythm, setOfferRhythm] = useState<OfferFrequency>("weekly");
  const [chosen, setChosen] = useState<{
    at: number;
    manual: boolean;
  } | null>(() =>
    draft?.first != null
      ? { at: draft.first, manual: draft.manual }
      : givenStart != null
        ? { at: givenStart, manual: false }
        : null
  );
  const [moves, setMoves] = useState<{
    key: string;
    at: Record<number, number>;
  }>({ key: "", at: draft?.overrides ?? {} });
  const [picking2, setPicking2] = useState<number | null>(null);
  const [datesOpen, setDatesOpen] = useState(false);
  const [moveError, setMoveError] = useState("");
  const [otherOpen, setOtherOpen] = useState(false);
  const [rhythmOpen, setRhythmOpen] = useState(false);
  const [ideaOpen, setIdeaOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState(notice ?? "");
  const [refused, setRefused] = useState(givenRefused ?? []);

  const asked = request ?? (requestShown as QuoteRequest | undefined);
  const defaultService: QuoteService | null = asked
    ? serviceForRequest(services, asked)
    : (services[0] ?? null);
  const service =
    services.find(s => s.index === serviceIndex) ?? defaultService;
  const minutes = service?.minutes ?? 60;
  const sittings = Math.min(
    MAX_SITTINGS,
    Math.max(1, count ?? service?.sittings ?? 1)
  );
  const priceCents = price ?? service?.priceCents ?? 0;
  const savedPct = data?.depositPercentage as number | null | undefined;
  const pct = quoteDepositPct(tier, savedPct, locked ? null : depositChoice);
  const shownPct = locked ? pct : (depositLive ?? pct);
  const usualPct = quoteDepositPct(tier, savedPct, null);

  // ── time ──────────────────────────────────────────────────
  const busy = useMemo(
    () => [
      ...busyFromSittings(
        ((calendar.data ?? []) as Row[]).map(row => ({
          id: row.id as number,
          startTime: row.startTime as string,
          endTime: row.endTime as string | null,
          status: row.status as string | null,
        }))
      ),
      ...refused,
    ],
    [calendar.data, refused]
  );
  // what the server holds over the next eight weeks (held move requests, live offers, the connected
  // calendar) joins the diary, so the first suggestions are times the server will take; held times
  // lapse within days, so eight weeks covers them. The server checks again when the quote is sent.
  const { excludePlanId } = useContext(QuoteTimeContext);
  const [serverFrom] = useState(() => Date.now());
  const server = useServerFreeTime({
    from: serverFrom,
    to: serverFrom + FREE_SLOT_WINDOW_DAYS * DAY_MS,
    minutes,
    excludePlanId,
  });
  const ctx = useMemo<ScheduleContext>(
    () =>
      withServerBusy(
        {
          workSchedule: data?.workSchedule,
          timeZone: zone,
          now,
          busy,
        },
        server.busy
      ),
    [data?.workSchedule, zone, now, busy, server.busy]
  );
  const rules = offer?.rules;
  const from = useMemo(
    () => (rules ? offerFrom(rules, now, zone) : undefined),
    [rules, now, zone]
  );
  const accept = useMemo(
    () =>
      offer
        ? (start: number) =>
            !offerEligibility(
              offer.rules,
              offer.issuedAt,
              new Date(now).toISOString(),
              [new Date(start).toISOString()],
              now,
              zone
            )
        : undefined,
    [offer, now, zone]
  );
  const suggestions = useMemo(
    () => suggestStarts(ctx, minutes, { day: lookDay, from, accept }),
    [ctx, minutes, lookDay, from, accept]
  );
  // a chosen time stays only while it is still free; otherwise the first suggestion takes its place
  const still =
    chosen &&
    (!accept || accept(chosen.at)) &&
    (chosen.manual
      ? clearOfBookings(ctx, chosen.at, minutes)
      : slotFits(ctx, chosen.at, minutes));
  const firstAt = still ? chosen!.at : (suggestions.starts[0] ?? null);
  const manual = !!(still && chosen!.manual);
  // a given start outside hours (a calendar slot after closing) is kept as a hand-picked time
  useEffect(() => {
    if (
      givenStart == null ||
      draft ||
      !data ||
      !calendar.data ||
      slotFits(ctx, givenStart, minutes)
    )
      return;
    if (clearOfBookings(ctx, givenStart, minutes))
      setChosen(c =>
        c && c.at === givenStart && !c.manual
          ? { at: givenStart, manual: true }
          : c
      );
    // only once the hours and the diary have loaded
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!data, !!calendar.data]);

  // ── the dates of every sitting ────────────────────────────
  const plain: QuoteDates | null = useMemo(
    () =>
      firstAt == null || offer
        ? null
        : planDates(ctx, firstAt, sittings, minutes, rhythm, manual),
    [ctx, firstAt, sittings, minutes, rhythm, manual, offer]
  );
  const offerKey =
    offer && sittings > 1 && firstAt != null && service
      ? `${offer.id}|${service.name}|${minutes}|${sittings}|${firstAt}|${priceCents}|${conversationId}`
      : null;
  const [offerCheck, setOfferCheck] = useState<{
    key: string;
    checking: boolean;
    feasible: OfferFrequency[];
    dates: Partial<Record<OfferFrequency, number[]>>;
    error: string;
  } | null>(null);
  useEffect(() => {
    if (!offerKey || !offer || !user || firstAt == null || !service) return;
    let cancelled = false;
    const found: Partial<Record<OfferFrequency, number[]>> = {};
    setOfferCheck({
      key: offerKey,
      checking: true,
      feasible: [],
      dates: {},
      error: "",
    });
    void feasibleOfferFrequencies(sittings, async frequency => {
      const result = await utils.booking.checkAvailability.fetch({
        conversationId: conversationId || 0,
        artistId: user.id,
        serviceName: service.name,
        serviceDuration: minutes,
        sittings,
        price: priceCents / 100,
        frequency,
        startDate: new Date(firstAt),
        completedBy: undefined,
        offerId: offer.id,
        timeZone: zone,
      });
      found[frequency] = result.dates.map(d => new Date(d).getTime());
      return result;
    })
      .then(result => {
        if (cancelled) return;
        setOfferCheck({
          key: offerKey,
          checking: false,
          feasible: result.feasible,
          dates: found,
          error: result.failure
            ? "Some rhythms could not be checked. Pick another first sitting to try again, or choose a rhythm that was checked."
            : !result.feasible.length
              ? `No rhythm fits all ${sittings} sittings within this offer’s dates. Choose fewer sittings or another first sitting.`
              : "",
        });
      })
      .catch(() => {
        if (!cancelled)
          setOfferCheck({
            key: offerKey,
            checking: false,
            feasible: [],
            dates: {},
            error: "Couldn’t check which rhythms fit this offer. Try again.",
          });
      });
    return () => {
      cancelled = true;
    };
    // the key names everything the check depends on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offerKey, user?.id]);
  const offerReady = offerCheck && offerCheck.key === offerKey;
  const offerFrequency: OfferFrequency | null = offerReady
    ? offerCheck.feasible.includes(offerRhythm)
      ? offerRhythm
      : (offerCheck.feasible[0] ?? null)
    : null;

  let starts: number[] = [];
  let clashes: number[] = [];
  if (firstAt != null) {
    if (!offer) {
      starts = plain?.starts ?? [];
      clashes = plain?.clashes ?? [];
    } else if (sittings === 1) starts = [firstAt];
    else if (offerFrequency) {
      starts = offerCheck?.dates[offerFrequency] ?? [];
      // the server found these; anything since taken still must not be sent
      clashes = starts.flatMap((s, i) =>
        clearOfBookings(ctx, s, minutes) ? [] : [i]
      );
    }
  }
  // sittings moved by hand belong to this plan only: another first sitting, count or rhythm drops them
  const planKey = `${firstAt}|${sittings}|${minutes}|${offer ? offerFrequency : rhythm}|${manual}`;
  if (
    draft?.overrides &&
    !moves.key &&
    firstAt != null &&
    firstAt === draft.first
  )
    setMoves({ key: planKey, at: draft.overrides });
  const overrides = moves.key === planKey ? moves.at : {};
  let moved: number[] = [];
  if (starts.length > 1 && Object.keys(overrides).length) {
    const stuck = new Set(clashes.map(i => starts[i]));
    const placed = withOverrides(ctx, starts, minutes, overrides);
    moved = placed.moved;
    starts = placed.starts;
    clashes = starts.flatMap((at, i) =>
      !moved.includes(i) && stuck.has(at) ? [i] : []
    );
  }
  const frequency: Sending["input"]["scheduling"]["frequency"] = offer
    ? (offerFrequency ?? "weekly")
    : (plain?.rhythm ?? "weekly");
  const issues = outsideHours(data?.workSchedule, zone, starts, minutes);
  const why = outsideSummary(issues, starts.length, zone, now);
  const offerProblem =
    offer && starts.length
      ? offerEligibility(
          offer.rules,
          offer.issuedAt,
          new Date(now).toISOString(),
          starts.map(s => new Date(s).toISOString()),
          now,
          zone
        )
      : null;

  // ── money ─────────────────────────────────────────────────
  const money = quoteMoney({
    priceCents,
    sittings,
    tier,
    depositPct: shownPct,
    offer: offer
      ? { rules: offer.rules, remainingValue: offer.remainingValue }
      : null,
  });

  // ── sending ───────────────────────────────────────────────
  const bar = useRef<SlideBarHandle>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** Set once the slide has closed the sheet: from then on the quote comes back as a new sheet. */
  const closed = useRef(false);
  const reopen = useCallback(
    (open: QuoteOpen, taken = false) => {
      if (mounted.current && !closed.current) {
        bar.current?.reset();
        setError(open.notice ?? "");
        if (taken && open.refused) {
          setRefused(open.refused);
          setChosen(null);
          setMoves({ key: "", at: {} });
        }
        return;
      }
      // the sheet has gone (or is falling): open it again as it was
      if (mode === "sheet" && !quoteStore.get()) openQuote(open);
    },
    [mode]
  );
  const held = useConfirmed<
    Sending,
    { conversationId: number; marked: boolean; emailed: boolean }
  >({
    run: async sending => {
      let target = sending.conversationId;
      if (!target) {
        if (!user || !sending.clientId)
          throw new Error("Choose who this quote is for.");
        const made = await utils.client.conversations.getOrCreate.mutate({
          artistId: user.id,
          clientId: sending.clientId,
        });
        target = (made as { id?: number } | null)?.id ?? null;
      }
      if (!target) throw new Error("Could not open the client conversation.");
      const made = await utils.client.sessionPlans.create.mutate({
        conversationId: target,
        offerId: sending.input.offerId,
        clientId: sending.clientId ?? undefined,
        serviceName: sending.input.serviceName,
        sessions: sending.input.sessions,
        scheduling: sending.input.scheduling,
        confirmedOutsideHours: sending.input.confirmedOutsideHours,
        replacesPlanId: sending.input.replacesPlanId,
      });
      // a client with no account yet is only emailed; "limit" and "off" mean no email went out
      const emailed = !(
        "clientEmail" in made &&
        (made.clientEmail === "limit" || made.clientEmail === "off")
      );
      // the quote is with the server now: a failure here must not read as the quote failing
      let marked = true;
      if (sending.leadId && leadAwaitsQuote(sending.leadStatus))
        marked = await utils.client.funnel.updateLeadStatus
          .mutate({ leadId: sending.leadId, status: "proposal_sent" })
          .then(
            () => true,
            () => false
          );
      // a quote answers a signed-in client's request, as a reply to it does
      if (sending.consultationId)
        marked = await utils.client.consultations.update
          .mutate({ id: sending.consultationId, status: "responded" })
          .then(
            () => true,
            () => false
          );
      if (sending.keys.length)
        void utils.client.savedDays.forget
          .mutate({ keys: sending.keys.slice(0, 4) })
          .then(() => utils.savedDays.list.invalidate())
          .catch(() => undefined);
      await Promise.all([
        utils.messages.list.invalidate({ conversationId: target }),
        utils.sessionPlans.invalidate(),
        utils.projects.summary.invalidate({ conversationId: target }),
        utils.conversations.list.invalidate(),
        utils.funnel.getLeads.invalidate(),
        utils.consultations.list.invalidate(),
        sending.leadId
          ? utils.funnel.getLead.invalidate({ leadId: sending.leadId })
          : undefined,
        sending.input.offerId
          ? utils.offers.conversation.invalidate({ conversationId: target })
          : undefined,
      ]);
      return { conversationId: target, marked, emailed };
    },
    text: s => `Sending the quote to ${s.first}`,
    doneText: (s, result) =>
      result.marked && result.emailed ? `Quote sent to ${s.first}` : "",
    undoneText: "Quote not sent",
    onUndo: s => reopen(s.reopen),
    onError: (e, s) => {
      // the diary or the hours may have changed under the quote: read them again
      void utils.appointments.getArtistCalendar.invalidate();
      void utils.artistSettings.get.invalidate();
      if (!refusedAsTaken(e)) {
        reopen({ ...s.reopen, notice: readableError(e) });
        return;
      }
      // the calendar cannot see what took these times, so keep them out and plan from the next free time
      const taken = s.input.sessions.map(item => {
        const start = Date.parse(item.startsAt);
        return { start, end: start + item.durationMinutes * 60000 };
      });
      reopen(
        {
          ...s.reopen,
          refused: [...(s.reopen.refused ?? []), ...taken],
          notice: refusedNotice(
            taken.map(t => t.start),
            s.input.scheduling.timeZone,
            Date.now()
          ),
          draft: s.reopen.draft
            ? { ...s.reopen.draft, first: null, manual: false, overrides: {} }
            : undefined,
        },
        true
      );
    },
    onDone: result => {
      if (!result.emailed)
        toast(
          "Quote saved, but we could not email them. Contact them yourself.",
          { tone: "attention", ms: 8000 }
        );
      else if (!result.marked)
        toast("Quote sent. The request could not be marked quoted", {
          tone: "attention",
          ms: 5000,
        });
      onSent?.(result.conversationId);
    },
  });
  const pendingRef = useRef(false);
  pendingRef.current = held.pending;
  // inside another screen's sheet, closing that sheet is leaving the quote: send what is held now
  const flushHeldQuote = held.flush;
  useEffect(
    () => () => {
      if (mode === "inline") flushHeldQuote();
    },
    [mode, flushHeldQuote]
  );

  const ready =
    !!data && !!calendar.data && !plan.isLoading && (!leadId || !!leadRow);
  const blocked = !known
    ? "Choose who this quote is for first"
    : !service
      ? "Add a service in Settings first"
      : firstAt == null
        ? "Pick a time first"
        : offer && sittings > 1 && !offerFrequency
          ? offerReady
            ? offerCheck.error || "No rhythm fits this offer"
            : "Checking the offer’s dates"
          : clashes.length
            ? `${dayLabel(starts[clashes[0]], zone, now)} is taken. Change the rhythm or the first sitting`
            : starts.length !== sittings
              ? "Pick a time first"
              : offerProblem
                ? offerProblem
                : priceCents <= 0
                  ? "Set a price first"
                  : null;

  const draftNow = (): QuoteDraft => ({
    conversationId,
    leadId,
    consultationId,
    clientId,
    serviceIndex: service?.index ?? 0,
    count: sittings,
    first: firstAt,
    manual,
    rhythm,
    priceCents,
    depositPct: locked ? null : depositChoice,
    overrides,
  });
  const send = () => {
    if (!ready || blocked || !service || held.pending)
      return { ok: false, error: blocked ?? "Wait a moment and try again" };
    setError("");
    const sending: Sending = {
      conversationId,
      clientId,
      leadId,
      leadStatus: (leadRow?.status as string | undefined) ?? null,
      // one already answered, withdrawn or closed keeps its status
      consultationId:
        inbox.isLoading ||
        inbox.missing ||
        requests.some(r => r.consultationId === consultationId)
          ? consultationId
          : null,
      first: first === "your client" ? "your client" : first,
      input: {
        offerId: offer?.id,
        serviceName: service.name,
        sessions: planSessions(starts, minutes, priceCents, pct),
        scheduling: {
          frequency,
          timeZone: zone,
          autoScheduled:
            !manual && !(plain?.adjusted.length ?? 0) && !moved.length,
        },
        // the reason is on screen beside the slide, so sliding is the confirmation for each sitting
        confirmedOutsideHours: outsideHoursKeys(
          data?.workSchedule,
          zone,
          starts,
          minutes
        ),
        replacesPlanId: replacesPlanId ?? undefined,
      },
      keys: saved ? keys : [],
      reopen: {
        conversationId: givenConversation,
        leadId: givenLead,
        consultationId: givenConsultation,
        request,
        replacesPlanId,
        day: givenDay,
        start: givenStart,
        offer,
        refused,
        draft: draftNow(),
      },
    };
    return held.confirm(sending);
  };

  // ── title ─────────────────────────────────────────────────
  const title = !known
    ? "New quote"
    : requestShown
      ? `Quote for ${first}`
      : `Book in ${first}`;
  useEffect(() => {
    sheet?.setTitle(title);
  }, [sheet, title]);

  // the stand-in pay line by the slide shows only while the proposal's figure is out of sight
  const previewRef = useRef<HTMLDivElement>(null);
  const [figureAway, setFigureAway] = useState(false);
  useEffect(() => {
    const el = previewRef.current?.querySelector(".tf-prop-fig");
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setFigureAway(!entry.isIntersecting),
      { rootMargin: "0px 0px -140px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ready, known]);

  const otherId = useId();
  const datesId = useId();
  const loading =
    settings.isLoading ||
    (!!leadId && lead.isLoading) ||
    (!!conversationId && conversation.isLoading);
  const failed = settings.error || lead.error || conversation.error;

  if (failed && !data)
    return (
      <div className={cx("tf-quote", mode === "inline" && "tf-quote--inline")}>
        <Card tight className="tf-quote-note">
          <StatusLine tone="attention">{readableError(failed)}</StatusLine>
          <Button
            small
            onClick={() => {
              void settings.refetch();
              if (leadId) void lead.refetch();
              if (conversationId) void conversation.refetch();
            }}
          >
            Try again
          </Button>
        </Card>
      </div>
    );
  if (loading)
    return (
      <div className={cx("tf-quote", mode === "inline" && "tf-quote--inline")}>
        <p className="tf-cap" role="status">
          Getting your hours and services…
        </p>
      </div>
    );

  if (noConversation && leadRow) {
    const email =
      typeof leadRow.clientEmail === "string" ? leadRow.clientEmail.trim() : "";
    const phone =
      typeof leadRow.clientPhone === "string" ? leadRow.clientPhone.trim() : "";
    return (
      <div className={cx("tf-quote", mode === "inline" && "tf-quote--inline")}>
        <RequestBlock
          lead={leadRow}
          now={now}
          zone={zone}
          name={name}
          open={ideaOpen}
          onOpen={setIdeaOpen}
        />
        <Card tight className="tf-quote-note">
          <StatusLine tone="waiting">
            No conversation to send a quote into
          </StatusLine>
          <p className="tf-cap">
            This older request has no linked conversation, so a quote cannot
            reach {first}.{" "}
            {email || phone
              ? "Use the contact details they gave to follow up."
              : "They left no email or phone number, so follow up wherever they first got in touch."}
          </p>
          {email || phone ? (
            <div className="tf-quote-contact">
              {email ? (
                <a
                  className="tf-btn tf-btn--small"
                  href={`mailto:${email}?subject=${encodeURIComponent("Your tattoo booking request")}`}
                >
                  <Icon name="message" size={18} />
                  Email {first}
                </a>
              ) : null}
              {phone ? (
                <a className="tf-btn tf-btn--small" href={`tel:${phone}`}>
                  <Icon name="phone" size={18} />
                  Call {phone}
                </a>
              ) : null}
            </div>
          ) : null}
        </Card>
      </div>
    );
  }

  // the quote being updated is taken back as this one is sent, so it is not counted as staying
  const pendingPlans = ((plans.data ?? []) as Row[]).filter(
    p => p.status === "pending" && p.id !== replacesPlanId
  ).length;
  const replacing = ((plans.data ?? []) as Row[]).some(
    p => p.status === "pending" && p.id === replacesPlanId
  );
  // artistSettings.quoteHoldHours: while set, a quote holds its dates from the moment it is sent
  const holdHours = (
    settings.data as { quoteHoldHours?: number | null } | undefined
  )?.quoteHoldHours;
  const chips = (() => {
    const list = [...suggestions.starts];
    if (firstAt != null && !list.includes(firstAt)) {
      if (list.length >= 3) list.pop();
      list.push(firstAt);
      list.sort((a, b) => a - b);
    }
    return list;
  })();
  // a time kept from the calendar outside hours is the chosen one: the "nothing fits" line would contradict it
  const lookNote =
    manual && firstAt != null && lookDay && dayKeyOf(firstAt, zone) === lookDay
      ? `${dayLabel(firstAt, zone, now)} ${timeLabel(firstAt, zone)} is outside your hours. The others are your next free times`
      : suggestions.note;
  const usual = service?.priceCents ?? 0;
  const prices = priceRange(usual, priceCents);
  const pickService = (index: number) => {
    setError("");
    setServiceIndex(index);
    setCount(null);
    setPrice(null);
    setRhythm("auto");
    setRhythmOpen(false);
  };

  return (
    <div
      className={cx("tf-quote", mode === "inline" && "tf-quote--inline")}
      data-tour-booking-step="review"
    >
      {error ? (
        <Card tight className="tf-quote-note" role="alert">
          <StatusLine tone="attention">{error}</StatusLine>
          <p className="tf-cap">
            Nothing was sent. Check the quote and send it again.
          </p>
        </Card>
      ) : null}

      {picking ? (
        <WhoPicker
          clients={(clients.data ?? []) as (Row | null)[]}
          requests={requests}
          missing={inbox.missing}
          onRetry={() => void inbox.refetch()}
          now={now}
          zone={zone}
          search={search}
          onSearch={setSearch}
          loading={clients.isLoading || inbox.isLoading}
          onRequest={r => {
            if (r.consultationId) {
              setConsultationId(r.consultationId);
              setPickedConversation(r.conversationId ?? null);
            } else setLeadId(r.id);
            setServiceIndex(null);
          }}
          onClient={id => setPickedClient(id)}
        />
      ) : requestShown ? (
        <RequestBlock
          lead={requestShown}
          now={now}
          zone={zone}
          name={name}
          open={ideaOpen}
          onOpen={setIdeaOpen}
          onChange={
            free
              ? () => {
                  setLeadId(null);
                  setConsultationId(null);
                  setPickedClient(null);
                  setPickedConversation(null);
                  setServiceIndex(null);
                }
              : undefined
          }
        />
      ) : (
        <section className="tf-quote-req" aria-label="Who this is for">
          <div className="tf-quote-who">
            <AvatarOrb name={name || first} src={avatar} size={44} />
            <div className="tf-grow">
              <div className="tf-quote-who-name">{name || "Client"}</div>
              <div className="tf-cap">
                Goes to your conversation with {first}
              </div>
            </div>
            {free ? (
              <button
                type="button"
                className="tf-quote-link tf-quote-change"
                aria-label="Change who this is for"
                onClick={() => {
                  setConsultationId(null);
                  setPickedClient(null);
                  setPickedConversation(null);
                }}
              >
                Change
              </button>
            ) : null}
          </div>
        </section>
      )}

      {offer ? (
        <Card tight className="tf-quote-note">
          <StatusLine tone="paid">
            {offer.rules.name}
            {" · "}
            {offer.rules.valueType === "percentage"
              ? `${offer.rules.value}% off`
              : formatAudShort(offer.remainingValue)}
          </StatusLine>
          <p className="tf-cap">
            {offer.rules.sittingMonths?.length
              ? `Sittings in ${offer.rules.sittingMonths
                  .map(m =>
                    formatInTimeZone(
                      instantAt(`${m}-15`, 720, zone),
                      zone,
                      "MMMM yyyy"
                    )
                  )
                  .join(", ")}`
              : "The offer’s dates apply"}
            {offer.rules.expiresAt
              ? `. The deposit is due before ${formatInTimeZone(new Date(offer.rules.expiresAt), zone, "EEE d MMM, h:mm a").replace(/AM$|PM$/, m => m.toLowerCase())}`
              : ""}
          </p>
        </Card>
      ) : null}

      {replacing && !picking ? (
        <Card tight className="tf-quote-note">
          <StatusLine tone="waiting">
            This updates the quote waiting for {first}’s deposit
          </StatusLine>
          <p className="tf-cap">
            Sending it takes the old quote back in the same step, so {first} can
            only pay this one.
          </p>
        </Card>
      ) : null}

      {pendingPlans && !picking ? (
        <Card tight className="tf-quote-note">
          <StatusLine tone="waiting">
            {pendingPlans === 1
              ? `A quote is already waiting for ${first}’s deposit`
              : `${pendingPlans} quotes are already waiting for ${first}’s deposit`}
          </StatusLine>
          <p className="tf-cap">
            Sending this one does not take {pendingPlans === 1 ? "it" : "them"}{" "}
            back. {first} can pay any quote that is still open, so withdraw the
            old one in your conversation if this replaces it.
          </p>
        </Card>
      ) : null}

      {saved && !givenDay && givenStart == null && !picking ? (
        <div
          className={cx(
            "tf-quote-saved",
            firstAt != null && dayKeyOf(firstAt, zone) === saved && "is-on"
          )}
        >
          <Icon name="calendar" size={18} />
          <span className="tf-grow">
            {firstAt != null && dayKeyOf(firstAt, zone) === saved
              ? "Using the day you saved"
              : `The day you saved for ${first}: ${dayLabel(instantAt(saved, 720, zone), zone, now)}`}
          </span>
          <button
            type="button"
            className="tf-quote-link"
            onClick={() => void savedDays.forget(keys)}
          >
            Forget it
          </button>
        </div>
      ) : null}

      {!picking && service ? (
        <section className="tf-quote-sec" aria-label="What the client will see">
          <h3 className="tf-over">What {first} will see</h3>
          <div ref={previewRef}>
            <ProposalPreview
              serviceName={service.name}
              sittings={sittings}
              minutes={minutes}
              starts={starts.map(s => new Date(s))}
              stuck={clashes}
              money={money}
              side="artist"
              clientFirstName={first === "your client" ? undefined : first}
              live={priceLive || depositLive != null}
              timeZone={zone}
              now={new Date(now)}
            />
          </div>
          {money.offerCents > 0 ? (
            <p className="tf-cap tf-quote-offer-line">
              {money.offerLabel} of {formatAud(money.offerCents)} on{" "}
              {formatAud(money.originalCents)}. The server applies the offer
              again when it saves the quote.
            </p>
          ) : null}
        </section>
      ) : null}

      {!services.length && !settings.isLoading ? (
        <Card tight className="tf-quote-note">
          <StatusLine tone="waiting">No services yet</StatusLine>
          <p className="tf-cap">
            A quote starts from one of your services: its length, sittings and
            price.
          </p>
          <Button small href="/settings?section=work-hours">
            Set up your services
          </Button>
        </Card>
      ) : null}

      {service && services.length > 1 ? (
        <section className="tf-quote-sec" aria-label="Service">
          <h3 className="tf-over">Service</h3>
          <Chips
            label="Service"
            scroll
            className="tf-quote-bleed"
            value={service.index}
            options={services.map(s => ({
              value: s.index,
              label: s.name,
              sub: `${s.sittings > 1 ? `${s.sittings} × ` : ""}${durationLabel(s.minutes)}, ${formatAudShort(s.priceCents)}`,
            }))}
            onChange={v => v != null && pickService(v)}
          />
        </section>
      ) : null}

      {service ? (
        <section
          className="tf-quote-sec"
          aria-label={sittings > 1 ? "First sitting" : "When"}
        >
          <h3 className="tf-over">{sittings > 1 ? "First sitting" : "When"}</h3>
          {!ready ? (
            <p className="tf-cap" role="status">
              Finding your next free times…
            </p>
          ) : chips.length ? (
            <div
              className="tf-quote-slots"
              role="group"
              aria-label="Suggested times"
            >
              {chips.map(s => (
                <Chip
                  key={s}
                  on={s === firstAt}
                  sub={timeLabel(s, zone)}
                  onClick={() => {
                    setError("");
                    setChosen({ at: s, manual: false });
                    setOtherOpen(false);
                  }}
                >
                  {dayLabel(s, zone, now)}
                </Chip>
              ))}
            </div>
          ) : (
            <p className="tf-cap">
              No free time of {durationLabel(minutes)} in your hours for the
              next ten weeks. Try Other day, or check your working hours.
            </p>
          )}
          {ready ? (
            <button
              type="button"
              className={cx(
                "tf-chip tf-quote-other-chip",
                otherOpen && "is-open"
              )}
              aria-expanded={otherOpen}
              aria-controls={otherOpen ? otherId : undefined}
              onClick={() => setOtherOpen(o => !o)}
            >
              <Icon name="calendar" size={16} />
              Other day
              <Icon name="down" size={16} className="tf-quote-other-turn" />
            </button>
          ) : null}
          {ready && service.sittings === 1 && count == null ? (
            <button
              type="button"
              className="tf-quote-link"
              onClick={() => {
                setError("");
                setCount(2);
              }}
            >
              Add another sitting
            </button>
          ) : null}
          {lookNote && !otherOpen ? <p className="tf-cap">{lookNote}</p> : null}
          {otherOpen && ready ? (
            <DayPick
              id={otherId}
              ctx={ctx}
              minutes={minutes}
              chosen={firstAt}
              accept={accept}
              onChoose={(start, byHand) => {
                setError("");
                setChosen({ at: start, manual: byHand });
                setOtherOpen(false);
              }}
            />
          ) : null}
        </section>
      ) : null}

      {service && (service.sittings > 1 || count != null) ? (
        <section className="tf-quote-sec" aria-label="Sittings">
          <h3 className="tf-over">Sittings</h3>
          <div className="tf-quote-row">
            <div className="tf-grow">
              <div className="tf-quote-row-title">
                {many(sittings, "sitting", "sittings")}
              </div>
              <div className="tf-cap">
                {rhythmWords({
                  sittings,
                  firstAt,
                  plan: plain,
                  rhythm,
                  offer: !!offer,
                  offerFrequency,
                  checking: !!offer && sittings > 1 && !offerReady,
                  zone,
                  now,
                  starts,
                  clashes,
                  manual,
                })}
              </div>
            </div>
            <Stepper
              label="sittings"
              value={sittings}
              min={1}
              max={MAX_SITTINGS}
              onChange={n => {
                setError("");
                setCount(n);
              }}
              className="tf-quote-stepper"
            />
          </div>
          {sittings > 1 && !offer ? (
            <button
              type="button"
              className="tf-quote-link"
              aria-expanded={rhythmOpen}
              onClick={() => setRhythmOpen(o => !o)}
            >
              {rhythmOpen ? "Hide rhythm" : "Change rhythm"}
            </button>
          ) : null}
          {sittings > 1 && !offer && rhythmOpen ? (
            <Chips
              label="Rhythm"
              value={rhythm}
              options={[
                { value: "auto" as RhythmChoice, label: "Best fit" },
                ...(["weekly", "biweekly", "monthly"] as Rhythm[]).map(r => ({
                  value: r as RhythmChoice,
                  label: rhythmLabel(r),
                })),
              ]}
              onChange={v => {
                if (!v) return;
                setError("");
                setRhythm(v);
              }}
            />
          ) : null}
          {sittings > 1 && offer && offerReady && offerCheck.feasible.length ? (
            <Chips
              label="Rhythm"
              value={offerFrequency}
              options={OFFER_FREQUENCIES.filter(([f]) =>
                offerCheck.feasible.includes(f)
              ).map(([f, label]) => ({ value: f, label }))}
              onChange={v => {
                if (!v) return;
                setError("");
                setOfferRhythm(v);
              }}
            />
          ) : null}
          {sittings > 1 && starts.length === sittings ? (
            <button
              type="button"
              className="tf-quote-link"
              aria-expanded={datesOpen}
              aria-controls={datesId}
              onClick={() => setDatesOpen(o => !o)}
            >
              {datesOpen ? "Hide the dates" : "See or change each date"}
            </button>
          ) : null}
          {sittings > 1 && datesOpen && starts.length === sittings ? (
            <ol
              className="tf-quote-dates"
              id={datesId}
              aria-label="Every sitting"
            >
              {starts.map((at, i) => (
                <li
                  key={`${i}-${at}`}
                  className={cx(clashes.includes(i) && "is-taken")}
                >
                  <span className="tf-quote-dates-n" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="tf-grow">
                    <b>{dayLabel(at, zone, now)}</b>
                    <span className="tf-cap">
                      {clashes.includes(i)
                        ? "Taken. Pick another time"
                        : `${timeLabel(at, zone)}${moved.includes(i) ? ", moved by you" : ""}`}
                    </span>
                  </span>
                  {i > 0 ? (
                    <Button
                      small
                      aria-label={`Change sitting ${i + 1}, ${dayLabel(at, zone, now)}`}
                      onClick={() => setPicking2(i)}
                    >
                      Change
                    </Button>
                  ) : (
                    <span className="tf-cap">First</span>
                  )}
                </li>
              ))}
            </ol>
          ) : null}
          {moveError ? (
            <p className="tf-cap" role="alert">
              {moveError}
            </p>
          ) : null}
          {offer && offerReady && offerCheck.error ? (
            <p className="tf-cap" role="alert">
              {offerCheck.error}
            </p>
          ) : null}
        </section>
      ) : null}

      {service ? (
        <section
          className="tf-quote-sec"
          aria-label={sittings > 1 ? "Price per sitting" : "Price"}
        >
          <h3 className="tf-over">
            {sittings > 1 ? "Price per sitting" : "Price"}
          </h3>
          <FillBar
            label={sittings > 1 ? "Price per sitting" : "Price"}
            hideLabel
            steps
            value={priceCents / 100}
            min={usual > 0 ? prices.min : 0}
            max={prices.max}
            step={prices.step}
            ticks={usual > 0 ? [{ value: usual / 100 }] : undefined}
            format={v => formatAudShort(Math.round(v * 100))}
            onInput={v => {
              setPriceLive(true);
              setPrice(Math.round(v * 100));
            }}
            onChange={v => {
              setError("");
              setPriceLive(false);
              setPrice(Math.round(v * 100));
            }}
          />
          <div className="tf-quote-usual">
            <span className="tf-cap tf-grow">
              {usual <= 0
                ? `${service.name} has no saved price. Set one for this quote`
                : priceCents === usual
                  ? `Your usual price for ${aOrAn(service.name)} ${service.name.toLowerCase()}`
                  : `Your usual is ${formatAudShort(usual)}${sittings > 1 ? " a sitting" : ""}`}
            </span>
            {usual > 0 && priceCents !== usual ? (
              <Button
                small
                icon="undo"
                onClick={() => {
                  setError("");
                  setPrice(null);
                }}
              >
                Back to {formatAudShort(usual)}
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {service ? (
        <section className="tf-quote-sec" aria-label="Deposit">
          <h3 className="tf-over">Deposit</h3>
          <DepositBar
            value={pct}
            locked={locked}
            onInput={setDepositLive}
            onChange={v => {
              setError("");
              setDepositChoice(v);
            }}
            valueWords={v =>
              `${first === "your client" ? "your client" : first} pays ${formatAud(
                quoteMoney({ priceCents, sittings, tier, depositPct: v })
                  .payTodayCents
              )} to book`
            }
          />
          <div className="tf-quote-usual">
            <span className="tf-cap tf-grow">
              {locked
                ? native
                  ? `Your plan keeps the deposit at ${pct}%`
                  : `Fixed at ${pct}% on ${PAYMENT_TIERS[tier].label}. Choose your own on ${PAYMENT_TIERS.pro.label}, from ${DEPOSIT_RANGE.min}% to ${DEPOSIT_RANGE.max}%`
                : `${shownPct}% of each sitting, for this quote. Drag the bar to change it`}
            </span>
            {!locked && pct !== usualPct ? (
              <Button small icon="undo" onClick={() => setDepositChoice(null)}>
                Back to {usualPct}%
              </Button>
            ) : null}
          </div>
          <div className="tf-quote-receive">
            <div className="tf-quote-receive-line">
              You receive{" "}
              <b className="tf-num">{formatAud(money.receiveCents)}</b> of the
              deposit
            </div>
            <div className="tf-cap">
              {money.artistFeeCents > 0
                ? `${formatAud(money.artistFeeCents)} artist fee${native ? "" : ` on ${PAYMENT_TIERS[tier].label}`}. `
                : native
                  ? ""
                  : `No artist fee on ${PAYMENT_TIERS[tier].label}. `}
              {formatAud(Math.max(0, money.totalCents - money.depositCents))}{" "}
              still to come{" "}
              {sittings > 1 ? "on the sitting days" : "on the day"}
            </div>
          </div>
        </section>
      ) : null}

      {service ? (
        <CalendarPick
          open={picking2 != null}
          onClose={() => setPicking2(null)}
          minutes={minutes}
          who={first === "your client" ? null : first}
          title={
            picking2 != null ? moveTitle(picking2, starts, zone) : undefined
          }
          onPick={at => {
            const i = picking2;
            if (i == null) return;
            const trial = withOverrides(ctx, starts, minutes, {
              ...overrides,
              [i]: at,
            });
            if (!trial.moved.includes(i)) {
              setMoveError(
                `Sitting ${i + 1} has to stay after sitting ${i}${
                  i < starts.length - 1 ? ` and before sitting ${i + 2}` : ""
                }, clear of both. Pick another time`
              );
              return;
            }
            setMoveError("");
            setError("");
            setMoves({ key: planKey, at: { ...overrides, [i]: at } });
          }}
        />
      ) : null}

      <QuoteFoot mode={mode}>
        {why && !blocked ? (
          <div className="tf-quote-why" role="status">
            <StatusLine tone="waiting">{why}</StatusLine>
          </div>
        ) : null}
        {known && service ? (
          <div
            className={cx("tf-quote-foot-pay", figureAway && "is-on")}
            aria-hidden="true"
          >
            <span>
              {first === "your client" ? "Your client" : first} pays{" "}
              <b className="tf-num">{formatAud(money.payTodayCents)}</b> to book
            </span>
          </div>
        ) : null}
        <SlideBar
          ref={bar}
          disabled={!ready || !!blocked}
          label={
            !known
              ? "Slide to send"
              : why
                ? "Slide to send anyway"
                : `Slide to send to ${first}`
          }
          held={held.state === "held"}
          busyLabel="Sending"
          doneLabel={
            held.state === "held"
              ? `Sending to ${first} in a moment`
              : `Sent to ${first}`
          }
          hint={
            blocked && ready
              ? blocked
              : holdHours
                ? `Dates are held for ${holdHours} hours once sent`
                : `Dates are not held until ${first} pays the deposit`
          }
          onConfirm={send}
          after={
            mode === "sheet"
              ? () => {
                  // after an Undo inside the tick the quote stays open as it was
                  if (!pendingRef.current) return;
                  closed.current = true;
                  onClose?.();
                }
              : undefined
          }
        />
      </QuoteFoot>
    </div>
  );
}

/** "Sitting 2, 6 Mar to 20 Mar": where a moved sitting may go, said before the pick. */
function moveTitle(i: number, starts: readonly number[], zone: string): string {
  const day = (at: number) => formatInTimeZone(at, zone, "d MMM");
  return i < starts.length - 1
    ? `Sitting ${i + 1}, ${day(starts[i - 1])} to ${day(starts[i + 1])}`
    : `Sitting ${i + 1}, after ${day(starts[i - 1])}`;
}

const aOrAn = (word: string) => (/^[aeiou]/i.test(word) ? "an" : "a");

function QuoteFoot({
  mode,
  children,
}: {
  mode: "sheet" | "inline";
  children: React.ReactNode;
}) {
  return mode === "sheet" ? (
    <SheetFoot className="tf-quote-foot">{children}</SheetFoot>
  ) : (
    <div className="tf-quote-foot tf-quote-foot--inline">{children}</div>
  );
}

function rhythmWords(o: {
  sittings: number;
  firstAt: number | null;
  plan: QuoteDates | null;
  rhythm: RhythmChoice;
  offer: boolean;
  offerFrequency: OfferFrequency | null;
  checking: boolean;
  zone: string;
  now: number;
  starts: number[];
  clashes: number[];
  manual: boolean;
}): string {
  if (o.sittings === 1) return "One sitting, so no rhythm to keep";
  if (o.firstAt == null) return "Pick the first sitting and the rest follow";
  if (o.offer) {
    if (o.checking) return "Checking which rhythms fit this offer…";
    if (!o.offerFrequency) return "No rhythm fits the offer yet";
    const label =
      OFFER_FREQUENCIES.find(([f]) => f === o.offerFrequency)?.[1] ?? "";
    const last = o.starts[o.starts.length - 1];
    return `${label}, found inside the offer’s dates${last ? `. The last is ${dayLabel(last, o.zone, o.now)}` : ""}`;
  }
  const plan = o.plan;
  if (!plan) return "";
  const label = rhythmLabel(plan.rhythm);
  if (o.manual && o.starts.length > 1) {
    // the first is the artist's own time outside hours; the rest were found in the hours
    const later = o.starts.slice(1);
    const weekday = (s: number) => formatInTimeZone(s, o.zone, "EEEE");
    const oneDay = later.every(s => weekday(s) === weekday(later[0]));
    const oneTime = later.every(
      s => timeLabel(s, o.zone) === timeLabel(later[0], o.zone)
    );
    let manualWords = `Your own time first, then ${label.toLowerCase()} in your hours${
      oneDay && plan.rhythm !== "monthly" ? `, ${weekday(later[0])}s` : ""
    }${oneTime ? ` at ${timeLabel(later[0], o.zone)}` : ", times vary"}`;
    if (o.clashes.length)
      manualWords += `. ${dayLabel(o.starts[o.clashes[0]], o.zone, o.now)} is taken`;
    return manualWords;
  }
  const when =
    plan.rhythm === "monthly"
      ? `on the ${ordinal(Number(formatInTimeZone(o.firstAt, o.zone, "d")))}`
      : `${formatInTimeZone(o.firstAt, o.zone, "EEEE")}s`;
  let words = `${plan.shifted.length ? `Mostly ${label.toLowerCase()}` : label}, ${when}${
    plan.sameTime ? ` at ${timeLabel(o.firstAt, o.zone)}` : ", times vary"
  }`;
  if (o.rhythm === "auto" && plan.rhythm !== "weekly")
    words += ". Weekly was not free";
  const bits: string[] = [];
  if (plan.shifted.length)
    bits.push(
      `${many(plan.shifted.length, "date", "dates")} moved to the next free day`
    );
  const timeOnly = plan.adjusted.length - plan.shifted.length;
  if (timeOnly)
    bits.push(
      `${timeOnly} ${timeOnly === 1 ? "starts" : "start"} at a different time`
    );
  if (bits.length) words += `. ${bits.join(", ")}`;
  if (o.clashes.length)
    words += `. ${dayLabel(o.starts[o.clashes[0]], o.zone, o.now)} is taken`;
  return words;
}

function ordinal(n: number) {
  const tail =
    n % 100 >= 11 && n % 100 <= 13
      ? "th"
      : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ||
        "th";
  return `${n}${tail}`;
}

/** The request on top: the photos sent with it, who asked and when, their words, and the facts. */
function RequestBlock({
  lead,
  now,
  zone,
  name,
  open,
  onOpen,
  onChange,
}: {
  lead: Row;
  now: number;
  /** The artist's zone. */
  zone: string;
  name: string;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChange?: () => void;
}) {
  const photos = (
    Array.isArray(lead.referenceImages)
      ? (lead.referenceImages as unknown[])
      : []
  ).filter((p): p is string => typeof p === "string");
  const idea = String(lead.projectDescription ?? "").trim();
  const long = idea.length > 120;
  const asked = timeOf(lead.createdAt);
  const who = name || String(lead.clientName ?? "") || "New client";
  const facts = [
    tidy(lead.estimatedSize),
    tidy(lead.preferredTimeframe),
    tidy(lead.placement),
    ...(Array.isArray(lead.stylePreferences)
      ? (lead.stylePreferences as unknown[]).map(tidy)
      : []),
  ].filter(Boolean);
  return (
    <section className="tf-quote-req" aria-label="The request">
      {photos.length ? (
        <div
          className={cx(
            "tf-hscroll tf-quote-photos",
            photos.length === 1 && "is-one"
          )}
          role="group"
          aria-label="Photos sent with the request"
        >
          {photos.slice(0, 6).map((src, i) => (
            <Photo
              key={`${src}-${i}`}
              src={getAssetUrl(src)}
              alt={`Reference ${i + 1} from ${firstOf(who)}`}
              ratio={photos.length === 1 ? "16 / 9" : "4 / 5"}
              radius={18}
              eager={i === 0}
            />
          ))}
        </div>
      ) : null}
      <div className="tf-quote-who">
        <AvatarOrb name={who} size={44} />
        <div className="tf-grow">
          <div className="tf-quote-who-name">{who}</div>
          <div className="tf-cap">
            {asked != null
              ? `Asked ${fmtAgo(asked, now, zone).toLowerCase()}`
              : "Booking request"}
          </div>
        </div>
        {onChange ? (
          <button
            type="button"
            className="tf-quote-link tf-quote-change"
            aria-label="Change who this is for"
            onClick={onChange}
          >
            Change
          </button>
        ) : null}
      </div>
      {idea ? (
        <p
          className={cx("tf-quote-idea", long && !open && "tf-clamp")}
          style={{ "--lines": 3 } as React.CSSProperties}
        >
          {idea}
        </p>
      ) : null}
      {long ? (
        <button
          type="button"
          className="tf-quote-link"
          aria-expanded={open}
          onClick={() => onOpen(!open)}
        >
          {open ? "Show less" : "Read it all"}
        </button>
      ) : null}
      {facts.length ? (
        <div className="tf-wrap tf-quote-facts">
          {facts.map(f => (
            <Chip key={f}>{f}</Chip>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** Who the quote is for, when the sheet was opened from a free slot: new requests, then clients. */
function WhoPicker({
  clients,
  requests,
  missing,
  onRetry,
  now,
  zone,
  search,
  onSearch,
  loading,
  onRequest,
  onClient,
}: {
  clients: (Row | null)[];
  requests: RequestRow[];
  /** Some requests could not be read. */
  missing: boolean;
  onRetry: () => void;
  now: number;
  /** The artist's zone. */
  zone: string;
  search: string;
  onSearch: (value: string) => void;
  loading: boolean;
  onRequest: (request: RequestRow) => void;
  onClient: (id: string) => void;
}) {
  // a request with no conversation cannot take a quote, so it is not offered here
  const cards = requests.filter(l => l && l.conversationId);
  const asked = new Set(cards.map(l => l.clientId).filter(Boolean));
  const q = search.trim().toLowerCase();
  const people = clients
    .filter((c): c is Row => !!c && !asked.has(c.id))
    .filter(c =>
      [c.name, c.email].filter(Boolean).join(" ").toLowerCase().includes(q)
    )
    .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));
  return (
    <section className="tf-quote-req" aria-label="Who this is for">
      <h3 className="tf-over">Who is it for</h3>
      {cards.length ? (
        <div className="tf-hscroll tf-quote-cards">
          {cards.map(l => {
            const name = String(l.clientName ?? "New client");
            const first =
              firstOf(l.clientFirstName as string | undefined) || firstOf(name);
            const sub =
              [tidy(l.estimatedSize), tidy(l.preferredTimeframe).toLowerCase()]
                .filter(Boolean)
                .join(", ") || "Tattoo request";
            const at = timeOf(l.createdAt);
            const photo = Array.isArray(l.referenceImages)
              ? (l.referenceImages as unknown[]).find(
                  (p): p is string => typeof p === "string"
                )
              : undefined;
            return (
              <Postcard
                key={l.consultationId ? `consultation-${l.id}` : `lead-${l.id}`}
                mini
                src={photo ? getAssetUrl(photo) : null}
                hue={hueOf(name)}
                idea={String(l.projectDescription ?? "")}
                name={first}
                sub={sub}
                tag={at != null ? fmtAgo(at, now, zone) : undefined}
                label={`Quote for ${name}, ${sub.toLowerCase()}`}
                onClick={() => onRequest(l)}
              />
            );
          })}
        </div>
      ) : null}
      <p className="tf-cap">
        {loading
          ? "Getting your clients…"
          : cards.length
            ? "Or someone you already know"
            : missing
              ? "Your requests did not load."
              : clients.length
                ? "No requests are waiting. Pick someone you already know"
                : "Clients appear here after they send a booking request."}
      </p>
      {missing && !loading ? (
        <Button small onClick={onRetry}>
          {cards.length ? "Load the rest of your requests" : "Try again"}
        </Button>
      ) : null}
      {clients.length > 8 ? (
        <TextField
          label="Search your clients"
          value={search}
          onChange={onSearch}
        />
      ) : null}
      {people.length ? (
        <div className="tf-hscroll tf-quote-people">
          {people.map(c => (
            <button
              key={String(c.id)}
              type="button"
              className="tf-quote-person"
              aria-label={`Quote for ${String(c.name ?? "Client")}`}
              onClick={() => onClient(String(c.id))}
            >
              <AvatarOrb
                name={String(c.name ?? "Client")}
                src={(c.avatar as string | null) ?? null}
                size={48}
              />
              <span className="tf-clip">
                {firstOf(String(c.name ?? "Client"))}
              </span>
            </button>
          ))}
        </div>
      ) : null}
      {!loading && !clients.length && !cards.length ? (
        <Button small href="/artist-profile">
          Share your booking link
        </Button>
      ) : null}
    </section>
  );
}
