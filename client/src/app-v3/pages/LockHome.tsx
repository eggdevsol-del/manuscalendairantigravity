import { useCallback, useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { getAssetUrl } from "@/lib/assets";
import { messagePreview } from "../data/messagePresentation";
import { addDays, startOfDay } from "../design/calendarDays";
import { useNow } from "../design/LockParts";
import {
  Button,
  FlowScreen,
  Postcard,
  SectionLabel,
  formatAud,
  formatAudShort,
  hueOf,
  scheduling,
} from "../flow";
import {
  Group,
  Groups,
  MessagesBody,
  MiniCalendar,
  MoneyBody,
  NeedsBody,
  PeopleBody,
  SuppliesBody,
  type GroupId,
  type MoneyFacts,
  type PersonRow,
  type SupplyRow,
  type ThreadRow,
  useMoveNeeds,
} from "../flow/home/HomeGroups";
import {
  HomeFigure,
  HomeRings,
  HomeTopLine,
  type Load,
} from "../flow/home/HomeTop";
import {
  bookedRing,
  chairRing,
  dayDiff,
  fmtAgo,
  fmtDate,
  fmtDayTime,
  miniDays,
  needsTally,
  needsYou,
  nowCards,
  plural,
  readCalendar,
  receivedThisWeek,
  requestCards,
  tierOf,
  timeOf,
  toCollect,
  todays,
  whoNext,
  type HomeSitting,
} from "../flow/home/homeData";
import { NowCard, PaidLine, type SittingExtras } from "../flow/home/NowCard";
import { openQuote } from "../flow/quote";
import { openSitting } from "../flow/sitting";
import "../flow/home/home.css";

const BACK_DAYS = 30; // far enough back to see a finished sitting that still owes
const AHEAD_DAYS = 64; // this week and the eight after it
const HOUR = 3600000;
/** Sittings near enough to check their forms and balance request, and how many projects that may load. */
const CHECK_AHEAD = 48 * HOUR;
const CHECK_LIMIT = 8;

const loadOf = (q: {
  isLoading: boolean;
  error: unknown;
  data: unknown;
}): Load =>
  q.data !== undefined && q.data !== null
    ? "ready"
    : q.error
      ? "error"
      : "loading";

/**
 * The artist's Home: the whole business on one calm lock screen. A date line with Messages and the
 * avatar (the only way to Settings), one big figure saying who is next, three rings, the Now card,
 * new requests as postcards, then six groups that open in place, one at a time. Every value comes
 * from the server; what the server cannot tell Home is left out, not guessed.
 */
export default function LockHome() {
  const { user } = useAuth();
  const now = useNow();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const day0 = startOfDay(now);
  const range = useMemo(
    () => ({
      start: new Date(addDays(day0, -BACK_DAYS)),
      end: new Date(addDays(day0, AHEAD_DAYS)),
    }),
    [day0]
  );
  const calendar = trpc.appointments.getArtistCalendar.useQuery(
    { artistId: user?.id ?? "", startDate: range.start, endDate: range.end },
    { enabled: !!user?.id, refetchInterval: 60000 }
  );
  const settings = trpc.artistSettings.get.useQuery();
  const leads = trpc.funnel.getLeads.useQuery(
    { status: "new", limit: 20, offset: 0 },
    { refetchInterval: 30000 }
  );
  const conversations = trpc.conversations.list.useQuery(undefined, {
    refetchInterval: 30000,
  });
  const payout = trpc.payouts.nextPayout.useQuery();
  const earnings = trpc.payouts.earningsBreakdown.useQuery({
    period: "7d",
    timeZone: zone,
  });
  const clients = trpc.conversations.getClients.useQuery();
  const suppliers = trpc.suppliers.getSuppliers.useQuery();

  const [open, setOpen] = useState<GroupId | null>(null);
  const toggle = useCallback(
    (id: GroupId) => setOpen(o => (o === id ? null : id)),
    []
  );
  /** New totals shown while a change is held for Undo, by sitting. */
  const [totals, setTotals] = useState<Record<number, number>>({});
  const previewTotal = useCallback((id: number, cents: number | null) => {
    setTotals(t => {
      const next = { ...t };
      if (cents == null) delete next[id];
      else next[id] = cents;
      return next;
    });
  }, []);

  // ── Sittings ─────────────────────────────────────────────
  const calendarLoad: Load = !user?.id ? "loading" : loadOf(calendar);
  const read = useMemo(
    () => readCalendar((calendar.data ?? []) as Record<string, any>[]),
    [calendar.data]
  );
  // the Sitting sheet starts from the row already loaded, so it opens without waiting
  const rowById = useMemo(() => {
    const map = new Map<number, Record<string, any>>();
    for (const row of (calendar.data ?? []) as Record<string, any>[])
      if (row && typeof row.id === "number") map.set(row.id, row);
    return map;
  }, [calendar.data]);
  const openOne = useCallback(
    (s: HomeSitting, then?: "noshow") =>
      openSitting({
        appointmentId: s.id,
        conversationId: s.conversationId,
        startsAt: s.start,
        row: rowById.get(s.id) ?? null,
        then,
      }),
    [rowById]
  );
  const sittings = useMemo(
    () =>
      read.sittings.map(s =>
        totals[s.id] == null
          ? s
          : {
              ...s,
              estimateCents: totals[s.id],
              remainingCents: Math.max(0, totals[s.id] - s.paidCents),
            }
      ),
    [read.sittings, totals]
  );
  // hours are read on the artist's own clock, as the server checks them, never the device's
  const schedule = settings.data?.workSchedule;
  const artistZone = scheduling.scheduleZone(
    (settings.data as { timeZone?: string | null } | undefined)?.timeZone
  );
  const tier = tierOf(settings.data?.subscriptionTier);
  // working hours and the plan come from settings: without them the rings, the day and the net are not known
  const settingsLoad = loadOf(settings);
  const dayLoad: Load = calendarLoad !== "ready" ? calendarLoad : settingsLoad;
  const cards = nowCards(sittings, now);

  // Forms and the balance request live on the project, so the projects of the sittings near now are read.
  const near = sittings.filter(
    s =>
      s.conversationId &&
      ((s.status === "confirmed" &&
        s.end > now &&
        s.start - now < CHECK_AHEAD) ||
        (dayDiff(s.start, now) === 0 && s.status === "completed"))
  );
  // the Now cards' projects come first, so a card always learns about its own balance request
  const onCard = new Set(cards.cards.map(s => s.id));
  const nearProjects = [
    ...new Set(
      [
        ...near.filter(s => onCard.has(s.id)),
        ...near.filter(s => !onCard.has(s.id)),
      ].map(s => s.conversationId as number)
    ),
  ];
  const projectIds = nearProjects.slice(0, CHECK_LIMIT);
  const formsPartial = nearProjects.length > CHECK_LIMIT;
  const summaries = trpc.useQueries(t =>
    projectIds.map(id => t.projects.summary({ conversationId: id }))
  );
  const extras = new Map<number, SittingExtras>();
  const unsigned = new Map<number, number>();
  for (const s of near) {
    const index = projectIds.indexOf(s.conversationId as number);
    if (index < 0) continue;
    const query = summaries[index];
    const summary = query?.data as
      | {
          forms?: { appointmentId: number; status: string }[];
          sessions?: {
            id: number;
            pendingRequest?: { amountCents: number } | null;
            lapsedRequest?: {
              amountCents: number;
              expiresAt?: string | null;
            } | null;
          }[];
        }
      | undefined;
    if (!summary) {
      extras.set(s.id, { requestLoad: query ? loadOf(query) : "loading" });
      continue;
    }
    const forms = (summary.forms ?? []).filter(f => f.appointmentId === s.id);
    const waiting = forms.filter(f => f.status !== "signed").length;
    unsigned.set(s.id, waiting);
    extras.set(s.id, {
      forms: forms.length,
      unsignedForms: waiting,
      pendingRequest:
        summary.sessions?.find(x => x.id === s.id)?.pendingRequest ?? null,
      lapsedRequest:
        summary.sessions?.find(x => x.id === s.id)?.lapsedRequest ?? null,
      requestLoad: "ready",
    });
  }
  const summariesLoad: Load = summaries.some(q => q.isLoading)
    ? "loading"
    : summaries.some(q => q.error && !q.data)
      ? "error"
      : "ready";
  const needsLoad: Load =
    calendarLoad !== "ready" ? calendarLoad : summariesLoad;
  const needs = needsYou(sittings, unsigned, now);
  // clients waiting for an answer to a move they asked for count as needing the artist too
  const moves = useMoveNeeds();
  const tally = needsTally(needs, moves, formsPartial);

  const utils = trpc.useUtils();
  const refresh = useCallback(
    () =>
      Promise.all([
        utils.appointments.getArtistCalendar.invalidate(),
        utils.projects.summary.invalidate(),
      ]),
    [utils]
  );
  const retryCalendar = () => {
    void calendar.refetch();
    if (settings.error) void settings.refetch();
    for (const q of summaries) if (q.error) void q.refetch();
  };

  const who = calendarLoad === "ready" ? whoNext(sittings, now) : null;
  const chair = chairRing(sittings, schedule, now, artistZone);
  const booked = bookedRing(sittings, schedule, tier, now, artistZone);
  const today = todays(sittings, now);

  // ── Requests ─────────────────────────────────────────────
  const requests = requestCards(
    (leads.data?.leads ?? []) as Record<string, any>[],
    now
  );

  // ── Calendar ─────────────────────────────────────────────
  const mini = miniDays(sittings, read.busy, schedule, now, artistZone);
  const todayCents = today.reduce((sum, s) => sum + s.estimateCents, 0);

  // ── Messages ─────────────────────────────────────────────
  const chats = (conversations.data ?? []) as Record<string, any>[];
  const unread = chats.reduce((sum, c) => sum + (c.unreadCount || 0), 0);
  const threadOf = (c: Record<string, any>): ThreadRow => {
    const last = c.lastMessage;
    const at = timeOf(last?.createdAt);
    return {
      id: c.id,
      name: c.otherUser?.name || "Conversation",
      avatar: c.otherUser?.avatar ? getAssetUrl(c.otherUser.avatar) : null,
      text: `${last?.senderId && last.senderId === user?.id ? "You: " : ""}${messagePreview(last?.content, last?.messageType)}`,
      unread: c.unreadCount || 0,
      when: at == null ? "" : fmtAgo(at, now).replace(/ ago$/, ""),
    };
  };
  const threads = [...chats]
    .sort((a, b) => Number(!!b.unreadCount) - Number(!!a.unreadCount))
    .slice(0, 3)
    .map(threadOf);

  // ── Money ───────────────────────────────────────────────
  const payoutData =
    payout.data && !("error" in payout.data) ? payout.data : null;
  const collect = toCollect(sittings);
  const facts: MoneyFacts = {
    weekCents: earnings.data
      ? receivedThisWeek(earnings.data.daily ?? [], now)
      : null,
    weekLoad: loadOf(earnings),
    payout:
      payoutData && (payoutData.nextPayoutAmountCents ?? 0) > 0
        ? {
            cents: payoutData.nextPayoutAmountCents as number,
            arrives: timeOf(payoutData.nextPayoutArrivalDate),
          }
        : null,
    payoutsOff: !!payoutData && payoutData.connected === false,
    payoutLoad: payoutData ? "ready" : payout.isLoading ? "loading" : "error",
    collectCents: collect.cents,
    collectFrom: collect.from,
  };
  const moneySummary = facts.payout
    ? `${formatAud(facts.payout.cents)} pays out${facts.payout.arrives != null ? ` ${fmtDate(facts.payout.arrives)}` : " next"}`
    : facts.weekCents != null
      ? `${formatAud(facts.weekCents)} received this week`
      : collect.cents
        ? `${formatAud(collect.cents)} still to collect`
        : "This week so far";
  // each money line says for itself when its own figure is missing; the group only waits for the first
  const moneyLoad: Load =
    earnings.isLoading && payout.isLoading
      ? "loading"
      : !earnings.data && !payoutData
        ? "error"
        : "ready";

  // ── People: each client's next sitting in the eight weeks ahead ──
  const clientById = new Map(
    ((clients.data ?? []) as Record<string, any>[])
      .filter(Boolean)
      .map(c => [String(c.id), c])
  );
  const nextByClient = new Map<string, HomeSitting>();
  for (const s of sittings) {
    if (
      s.status !== "confirmed" ||
      !s.clientId ||
      s.end <= now ||
      s.start >= addDays(day0, 56) ||
      nextByClient.has(s.clientId)
    )
      continue;
    nextByClient.set(s.clientId, s);
  }
  const peopleAll = [...nextByClient.values()];
  const people: PersonRow[] = peopleAll.slice(0, 3).map(s => {
    const client = clientById.get(String(s.clientId));
    return {
      id: String(s.clientId),
      name: client?.name || s.name,
      avatar: client?.avatar ? getAssetUrl(client.avatar) : null,
      sub: `${s.total > 1 ? `Sitting ${s.index} of ${s.total}` : s.service}, ${fmtDayTime(s.start, now)}`,
      near: 1 - Math.min(56, Math.max(0, dayDiff(s.start, now))) / 57,
    };
  });

  // ── Supplies: carts left on this device, then the artist's suppliers ──
  const supplierList = (suppliers.data ?? []) as Record<string, any>[];
  const carts = supplierList.flatMap(s => {
    let count = 0;
    try {
      const basket = JSON.parse(
        sessionStorage.getItem(`tattoi-supply-basket:${user?.id}:${s.id}`) ||
          "{}"
      );
      for (const v of Object.values(basket))
        if (typeof v === "number" && Number.isInteger(v) && v > 0) count += v;
    } catch {
      // a basket that cannot be read is treated as empty
    }
    return count ? [{ supplier: s, count }] : [];
  });
  const cartItems = carts.reduce((sum, c) => sum + c.count, 0);
  const supplyRows: SupplyRow[] = [
    ...carts.map(({ supplier, count }) => ({
      key: `cart-${supplier.id}`,
      name: `${supplier.name} cart`,
      logo: supplier.logoUrl,
      sub: `${plural(count, "item")}, check the prices and order`,
      href: `/supplies?supplier=${supplier.id}&cart=1`,
      cart: true,
    })),
    ...supplierList.map(s => ({
      key: `supplier-${s.id}`,
      name: String(s.name),
      logo: s.logoUrl,
      sub: "Restock from this supplier",
      href: s.merchantId
        ? `/shop/supplier-${s.merchantId}`
        : `/supplies?supplier=${s.id}`,
      cart: false,
    })),
  ].slice(0, 3);

  const lastDay = mini.days[mini.days.length - 1];
  return (
    <FlowScreen name="home" tourTitle="Home">
      <HomeTopLine
        now={now}
        unread={unread}
        name={user?.name}
        avatar={user?.avatar ? getAssetUrl(user.avatar) : null}
      />
      <HomeFigure who={who} load={calendarLoad} onRetry={retryCalendar} />
      <HomeRings
        chair={chair}
        booked={booked}
        needs={tally.count}
        load={dayLoad}
        needsLoad={needsLoad}
        needsPartial={formsPartial}
        needsOpen={open === "needs"}
        onNeeds={() => setOpen("needs")}
      />

      {calendarLoad === "loading" ? (
        <span className="tf-home-wait tf-home-wait--card" aria-hidden="true" />
      ) : null}
      {cards.paidLine ? (
        <PaidLine
          sitting={cards.paidLine}
          onOpen={() => cards.paidLine && openOne(cards.paidLine)}
        />
      ) : null}
      {cards.cards.map(s => (
        <NowCard
          key={s.id}
          sitting={s}
          now={now}
          tier={tier}
          extras={extras.get(s.id)}
          onChanged={refresh}
          onPreviewTotal={previewTotal}
          onOpen={() => openOne(s)}
          onNoShow={() => openOne(s, "noshow")}
        />
      ))}

      {requests.length > 0 ? (
        <section className="tf-home-section" aria-label="Requests">
          <SectionLabel trail={`${requests.length} new`}>Requests</SectionLabel>
          <div className="tf-hscroll tf-home-cards" role="list">
            {requests.map(r => (
              <div role="listitem" key={r.id}>
                <Postcard
                  src={r.photo ? getAssetUrl(r.photo) : null}
                  hue={hueOf(r.name)}
                  idea={r.idea}
                  name={r.first}
                  sub={r.sub}
                  tag="New"
                  tagRight={r.ago || undefined}
                  onClick={() => openQuote({ leadId: r.id })}
                  label={r.label}
                />
              </div>
            ))}
          </div>
        </section>
      ) : leads.error && !leads.data ? (
        <section className="tf-home-section" aria-label="Requests">
          <SectionLabel>Requests</SectionLabel>
          <div className="tf-home-trouble" role="alert">
            <p className="tf-home-line">Requests did not load.</p>
            <Button small onClick={() => void leads.refetch()}>
              Try again
            </Button>
          </div>
        </section>
      ) : null}

      <Groups open={open}>
        <Group
          id="needs"
          icon="bell"
          title="Needs you"
          summary={tally.summary}
          tone={tally.tone}
          count={tally.count}
          open={open === "needs"}
          onToggle={toggle}
          load={needsLoad}
          what="what needs you"
          onRetry={retryCalendar}
        >
          <NeedsBody
            needs={needs}
            moves={moves}
            checkedProjects={formsPartial ? CHECK_LIMIT : undefined}
            onOpen={openOne}
          />
        </Group>
        <Group
          id="calendar"
          icon="calendar"
          title="Calendar"
          summary={
            today.length
              ? `${plural(today.length, "sitting")} today${todayCents ? `, ${formatAudShort(todayCents)}` : ""}`
              : mini.days[0].open
                ? "Nothing booked today"
                : "Not a working day"
          }
          open={open === "calendar"}
          onToggle={toggle}
          href="/calendar"
          footnote={`Today to ${fmtDate(lastDay.day)}`}
          load={dayLoad}
          what="your calendar"
          onRetry={retryCalendar}
        >
          <MiniCalendar days={mini.days} lo={mini.lo} hi={mini.hi} now={now} />
        </Group>
        <Group
          id="messages"
          icon="message"
          title="Messages"
          summary={
            unread
              ? plural(unread, "new message")
              : threads[0]
                ? `${threads[0].name.split(" ")[0]}: ${threads[0].text}`
                : "No conversations yet"
          }
          tone={unread ? "attention" : undefined}
          count={unread}
          open={open === "messages"}
          onToggle={toggle}
          href="/conversations"
          footnote={plural(chats.length, "conversation")}
          load={loadOf(conversations)}
          what="your messages"
          onRetry={() => void conversations.refetch()}
        >
          <MessagesBody threads={threads} />
        </Group>
        <Group
          id="money"
          icon="money"
          title="Money"
          summary={moneySummary}
          open={open === "money"}
          onToggle={toggle}
          href="/money"
          footnote={
            dayLoad === "ready"
              ? `${formatAudShort(booked.cents)} booked this week and the next 8 weeks, after fees`
              : undefined
          }
          load={moneyLoad}
          what="your money"
          onRetry={() => {
            void earnings.refetch();
            void payout.refetch();
          }}
        >
          <MoneyBody facts={facts} />
        </Group>
        <Group
          id="people"
          icon="people"
          title="People"
          summary={
            peopleAll.length
              ? `${plural(peopleAll.length, "client")} booked ahead`
              : "No one booked ahead"
          }
          open={open === "people"}
          onToggle={toggle}
          href="/clients"
          footnote={
            peopleAll.length > 3
              ? `And ${peopleAll.length - 3} more booked ahead`
              : "Next sittings, soonest first"
          }
          load={dayLoad}
          what="your clients"
          onRetry={retryCalendar}
        >
          <PeopleBody people={people} />
        </Group>
        <Group
          id="supplies"
          icon="box"
          title="Supplies"
          summary={
            cartItems
              ? `${plural(cartItems, "item")} in your cart`
              : supplierList.length
                ? supplierList.length === 1
                  ? `With ${supplierList[0].name}`
                  : plural(supplierList.length, "supplier")
                : "No suppliers yet"
          }
          tone={cartItems ? "waiting" : undefined}
          open={open === "supplies"}
          onToggle={toggle}
          href="/supplies"
          footnote={
            supplierList.length > 3
              ? `And ${supplierList.length - 3} more`
              : undefined
          }
          load={loadOf(suppliers)}
          what="your suppliers"
          onRetry={() => void suppliers.refetch()}
        >
          <SuppliesBody rows={supplyRows} />
        </Group>
      </Groups>
    </FlowScreen>
  );
}
