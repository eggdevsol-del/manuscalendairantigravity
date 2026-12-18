import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { provideQuoteOpener } from "../calendar/entryPoints";
import { FlowSheet, type RoutedSheetProps } from "../Sheet";
import { QuoteTimeContext } from "./DayPick";
import { QuoteForm } from "./QuoteForm";
import {
  closeQuote,
  openQuote,
  quoteStore,
  type QuoteOpen,
} from "./quoteStore";

/* One host draws the sheet: the first a page mounted, else the app shell's (a fallback host), so a
   page and the shell can both mount one; when it goes, the next one takes over. */
const hosts: { id: symbol; fallback: boolean }[] = [];
const drawer = () => (hosts.find(h => !h.fallback) ?? hosts[0])?.id;
const hostListeners = new Set<() => void>();
const hostsChanged = () => hostListeners.forEach(listener => listener());
let unprovide: (() => void) | null = null;

/**
 * What the Quote sheet adds to the quote being written: the quote the artist chose to replace in one
 * step (its own dates never block the new one, and sessionPlans.create withdraws it as the new one is
 * sent; null when nothing is replaced), and how long the artist holds quoted dates
 * (artistSettings.quoteHoldHours; null: no hold).
 */
export interface QuoteSendContext {
  excludePlanId?: number | null;
  replacesPlanId?: number | null;
  holdHours?: number | null;
}

/** The quote being replaced and the hold, for the form that sends the quote. */
export function useQuoteSend(): QuoteSendContext {
  return useContext(QuoteTimeContext) as QuoteSendContext;
}

/** The artist's hold on quoted dates in hours, or null when quotes hold nothing. */
function useHoldHours(): number | null {
  const settings = trpc.artistSettings.get.useQuery();
  const hours = (
    settings.data as { quoteHoldHours?: number | null } | undefined
  )?.quoteHoldHours;
  return typeof hours === "number" && hours > 0 ? hours : null;
}

/** "Dates are held for 48 hours": shown only while the artist holds quoted dates. */
export function HoldNote({ hours }: { hours: number | null }) {
  if (!hours) return null;
  return (
    <p className="tf-cap tf-quote-held" role="note">
      Dates are held for {hours} hours, or until the first sitting if that is
      sooner. If the deposit is not paid by then, the quote lapses.
    </p>
  );
}

/**
 * Gives the Quote form what its time pickers need to ask the server about free time. A quote replaces
 * another only when the artist chose to update that quote (openQuote replacesPlanId): only then are the
 * old quote's own dates left out of the busy times, and only then does sending withdraw it. A new quote
 * in a conversation that already has one waiting replaces nothing, so the old quote's held dates show
 * as taken here, exactly as the server will treat them.
 */
export function QuoteTime({
  replacesPlanId,
  children,
}: {
  conversationId?: number | null;
  /** The waiting quote the artist chose to update with this one; unset, nothing is replaced. */
  replacesPlanId?: number | null;
  children: ReactNode;
}) {
  const replaced = replacesPlanId ?? null;
  const holdHours = useHoldHours();
  const value = useMemo<QuoteSendContext>(
    () => ({ excludePlanId: replaced, replacesPlanId: replaced, holdHours }),
    [replaced, holdHours]
  );
  return (
    <QuoteTimeContext.Provider value={value}>
      <HoldNote hours={holdHours} />
      {children}
    </QuoteTimeContext.Provider>
  );
}

/** The calendar's free times open the Quote sheet while any host is mounted. */
const fromCalendar = (args: {
  day: string;
  start: number;
  requestId?: number;
  conversationId?: number | null;
  clientId?: string | null;
}) => {
  openQuote({
    leadId: args.requestId ?? null,
    conversationId: args.conversationId ?? null,
    clientId: args.clientId ?? null,
    day: args.day,
    start: args.start,
  });
};

/**
 * Draws the Quote sheet opened with openQuote(). Mount it once, anywhere inside the router; a second
 * host stays quiet while the first is mounted.
 */
export function QuoteSheetHost({
  onSent,
  fallback = false,
}: {
  /** The server took a quote: the conversation it went into. */
  onSent?: (conversationId: number) => void;
  /** The app shell's host: it draws only while no page has mounted one of its own. */
  fallback?: boolean;
}) {
  const me = useRef<symbol>(Symbol("quote-host"));
  const [, bump] = useState(0);
  useEffect(() => {
    const id = me.current;
    const listener = () => bump(n => n + 1);
    hostListeners.add(listener);
    hosts.push({ id, fallback });
    if (!unprovide) unprovide = provideQuoteOpener(fromCalendar);
    hostsChanged();
    return () => {
      hostListeners.delete(listener);
      hosts.splice(
        hosts.findIndex(h => h.id === id),
        1
      );
      if (!hosts.length && unprovide) {
        unprovide();
        unprovide = null;
      }
      hostsChanged();
    };
    // a host is either the shell's or a page's for as long as it is mounted
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const open = useSyncExternalStore(
    quoteStore.subscribe,
    quoteStore.get,
    quoteStore.get
  );
  const serial = useSyncExternalStore(
    quoteStore.subscribe,
    quoteStore.serial,
    quoteStore.serial
  );
  // the sheet that is closing stays drawn while it falls
  const [last, setLast] = useState<QuoteOpen | null>(open);
  if (open && open !== last) setLast(open);
  if (drawer() !== me.current) return null;
  const shown = open ?? last;
  return (
    <FlowSheet
      open={!!open}
      onClose={closeQuote}
      title="Quote"
      label="Quote"
      tall
      className="tf-sheet--quote"
    >
      {shown ? (
        <QuoteTime
          conversationId={shown.conversationId}
          replacesPlanId={shown.replacesPlanId}
        >
          <QuoteForm
            key={serial}
            {...shown}
            mode="sheet"
            onSent={onSent}
            onClose={closeQuote}
          />
        </QuoteTime>
      ) : null}
    </FlowSheet>
  );
}

/**
 * The Quote sheet for every artist page, mounted once in the artist routes. It loads this module, so
 * ?sheet=quote links work on any page, and the calendar's free times open the sheet. A quote sent from
 * a page with no conversation of its own on screen goes on to the conversation it went into.
 */
export function ArtistQuoteHost() {
  const [path, go] = useLocation();
  return (
    <QuoteSheetHost
      fallback
      onSent={id => {
        if (path !== `/chat/${id}`) go(`/chat/${id}`);
      }}
    />
  );
}

const num = (value: string | undefined) => {
  const n = Number(value);
  return value && Number.isFinite(n) ? n : null;
};

/** The Quote sheet by address, for links: ?sheet=quote&leadId=12, &conversationId=, &day=, &start=. */
export function QuoteRoutedSheet({ params, close }: RoutedSheetProps) {
  return (
    <QuoteTime conversationId={num(params.conversationId)}>
      <QuoteForm
        mode="sheet"
        conversationId={num(params.conversationId)}
        leadId={num(params.leadId)}
        day={/^\d{4}-\d{2}-\d{2}$/.test(params.day ?? "") ? params.day : null}
        start={num(params.start)}
        onClose={close}
      />
    </QuoteTime>
  );
}
