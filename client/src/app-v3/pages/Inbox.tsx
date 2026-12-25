import { Fragment, useEffect, useRef, useState } from "react";
import { Link, useLocation, useRoute, useSearch } from "wouter";
import { Sparkles } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { useConversations } from "@/hooks/useConversations";
import {
  useInboxRequests,
  type InboxRequest,
} from "@/features/chat/hooks/useInboxRequests";
import { requestRow } from "@/features/chat/requestRow";
import { useArtistReferral } from "@/features/chat/useArtistReferral";
import { trpc } from "@/lib/trpc";
import { messagePreview } from "../data/messagePresentation";
import { getAssetUrl } from "@/lib/assets";
import { firstImage } from "../design/lockHome";
import {
  AvatarOrb,
  Button,
  Card,
  Chips,
  Figure,
  FlowScreen,
  Icon,
  IconButton,
  StatusChip,
  TopBar,
} from "../flow";
import { useArtistZone } from "../flow/home/useArtistZone";
import { openSitting } from "../flow/sitting";
import {
  SEARCH_DEBOUNCE_MS,
  artistTime,
  listFigure,
  listTime,
  messageFromSearch,
  messageSearchRows,
  messageSearchTerm,
  rowPreview,
  when,
} from "../flow/thread";
import { Thread } from "./Thread";

type View = "All" | "Unread" | "Requests" | "Contacts";

/** The words typed, once the person has stopped typing for a moment. */
function useSettled(value: string, ms: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    // clearing the box answers at once; typing waits for a pause
    const timer = setTimeout(() => setSettled(value), value ? ms : 0);
    return () => clearTimeout(timer);
  }, [value, settled, ms]);
  return settled;
}

/**
 * The words in the search box when a message match was opened, and whose they were. The list and the
 * thread are separate routes, so opening a match (and coming back) draws a new list: it starts with
 * these words, until the person types something else. Signing out does not reload the page, so the
 * words are only given back to the same account: the next person on a shared device starts empty.
 */
let keptSearch: { userId: string; text: string } | null = null;

type JumpState = "finding" | "found" | "missing" | null;

/** How often the jump looks at the thread. */
const JUMP_TICK_MS = 200;
/** About 5 seconds with nothing loading and nothing new drawn: the message is not there. */
const JUMP_IDLE_TICKS = 25;
/** The most times the jump presses "Load older messages" (100 messages a page). */
const JUMP_MAX_LOADS = 20;

/**
 * Opens the thread at a message a search found: waits for the thread to draw it, asks for older
 * messages (the thread's own "Load older messages") until it appears, then scrolls it to the middle,
 * marks it for a moment and moves focus to it. A message from someone the reader blocked is folded
 * behind "Show messages"; the reader chose to open it, so the fold is opened once. It gives up calmly
 * only after a few seconds in which nothing loaded and nothing new was drawn, so a slow connection or
 * a long history is waited for. `again` runs the jump again for the same message.
 */
function useJumpToMessage(
  root: React.RefObject<HTMLElement | null>,
  conversationId: number | null,
  messageId: number | null,
  again: number
): JumpState {
  const [state, setState] = useState<JumpState>(null);
  useEffect(() => {
    if (!conversationId || !messageId) {
      setState(null);
      return;
    }
    setState("finding");
    let ticks = 0;
    let idle = 0;
    let loads = 0;
    let settles = 0;
    let drawn = 0;
    let unfolded = false;
    let lastLoadAt = -1;
    let unmark: ReturnType<typeof setTimeout> | undefined;
    const timer = setInterval(() => {
      ticks++;
      const box = root.current;
      const row = box?.querySelector<HTMLElement>(
        `[data-message-id="${messageId}"]`
      );
      if (row) {
        row.scrollIntoView?.({ block: "center" });
        // the thread keeps following new messages until it sees the scroll; check it stayed put
        if (++settles < 3) return;
        clearInterval(timer);
        row.setAttribute("tabindex", "-1");
        row.style.outline = "2px solid var(--tf-accent)";
        row.style.outlineOffset = "4px";
        row.style.borderRadius = "16px";
        row.focus({ preventScroll: true });
        unmark = setTimeout(() => {
          row.style.outline = "";
          row.style.outlineOffset = "";
          row.style.borderRadius = "";
        }, 2400);
        setState("found");
        return;
      }
      // the thread is still loading, or drew more messages: that is progress, not waiting in vain
      const older = box?.querySelector<HTMLButtonElement>(".tf-thr-older");
      const loading =
        !!older?.disabled ||
        !!box?.querySelector('.tf-thr-start[role="status"]');
      const rows = box?.querySelectorAll("[data-message-id]").length ?? 0;
      if (loading || rows > drawn) idle = 0;
      else idle++;
      drawn = Math.max(drawn, rows);
      const fold = box?.querySelector<HTMLButtonElement>(
        ".tf-thr-bubble--hidden .tf-thr-link"
      );
      if (fold && !unfolded) {
        unfolded = true;
        idle = 0;
        fold.click();
        return;
      }
      if (
        older &&
        !older.disabled &&
        loads < JUMP_MAX_LOADS &&
        ticks - lastLoadAt > 2
      ) {
        loads++;
        lastLoadAt = ticks;
        idle = 0;
        older.click();
        return;
      }
      const canLoadMore = !!older && !older.disabled && loads < JUMP_MAX_LOADS;
      if (idle > JUMP_IDLE_TICKS && !canLoadMore) {
        clearInterval(timer);
        setState("missing");
      }
    }, JUMP_TICK_MS);
    return () => {
      clearInterval(timer);
      if (unmark) clearTimeout(unmark);
    };
  }, [root, conversationId, messageId, again]);
  return state;
}

/** A signed-in client's request the artist has opened but not answered. */
const seen = (r: InboxRequest) => r.type === "consultation" && !!r.data?.viewed;

/** Where a request opens: its own page, or a signed-in client's in their conversation. */
const requestHref = (r: InboxRequest) =>
  r.leadId
    ? `/lead/${r.leadId}`
    : r.data?.conversationId
      ? `/chat/${r.data.conversationId}?consultationId=${r.id}`
      : null;

/** Requests waiting for an answer, as postcards: their first photo, their words and what they want. */
function RequestPostcards({ items }: { items: InboxRequest[] }) {
  return (
    <div className="iosm-posts">
      {items.map(item => {
        const r = requestRow(item);
        const img = firstImage(r.referenceImages);
        return (
          <Link
            key={`${item.type}-${item.id}`}
            href={requestHref(item) ?? "/conversations"}
            className="iosm-post"
          >
            {img ? (
              <img src={getAssetUrl(img)} alt="" />
            ) : (
              <span className="iosm-post-blank">
                <Sparkles />
              </span>
            )}
            <span>
              <i>{String(r.budgetLabel || "Budget to discuss")}</i>
              <strong>{String(r.clientName || "New client")}</strong>
              <q>{String(r.projectDescription || "No description yet")}</q>
              <em>
                {String(r.projectType || "Tattoo").replace(/-/g, " ")}
                {r.placement ? `, ${String(r.placement).toLowerCase()}` : ""}
              </em>
            </span>
          </Link>
        );
      })}
    </div>
  );
}

/**
 * Messages, for the artist and the client: a big figure (what is unread, and from whom), a name
 * search, and frosted rows. The artist keeps their views (Unread, Enquiries, Contacts), new request
 * postcards and new request rows here, restyled. On a wide screen the conversation opens beside the
 * list; on a phone it takes the screen.
 */
export default function Inbox() {
  const [, params] = useRoute("/chat/:id");
  const selected = Number(params?.id) || null;
  const [, go] = useLocation();
  const { user } = useAuth();
  const isArtist = user?.role === "artist" || user?.role === "admin";
  // suppliers have no artist search: "/discover" is not a page of theirs
  const isSupplier = user?.role === "merchant";
  const side = isArtist ? "artist" : "client";
  const query = useConversations();
  // the next sitting is on the artist's saved clock, whatever device this is
  const { zone, ready } = useArtistZone({ enabled: isArtist });
  const day = trpc.dashboard.getArtistOverview.useQuery(
    { timeZone: zone },
    { enabled: isArtist && ready }
  );
  const next = day.data?.nextAppointment;
  const requests = useInboxRequests({ includeSeen: true });
  useArtistReferral();
  const [search, setSearchText] = useState(() =>
    keptSearch && user?.id && keptSearch.userId === user.id
      ? keptSearch.text
      : ""
  );
  const setSearch = (text: string) => {
    keptSearch = null;
    setSearchText(text);
  };
  const [tab, setTab] = useState<View>("All");
  const typedTerm = messageSearchTerm(search);
  const term = messageSearchTerm(useSettled(search, SEARCH_DEBOUNCE_MS));
  const found = trpc.conversations.search.useQuery(
    { q: term || "", limit: 20 },
    {
      enabled: !!term,
      staleTime: 15000,
      retry: 1,
      placeholderData: prev => prev,
    }
  );
  // the words the results on screen were found for, while newer ones load
  const foundFor = useRef<string | null>(null);
  if (term && found.data && !found.isPlaceholderData) foundFor.current = term;
  const searching = !!typedTerm;
  const threadBox = useRef<HTMLElement>(null);
  const target = messageFromSearch(useSearch());
  // tapping the match already open scrolls back to it (the address does not change)
  const [jumpAgain, setJumpAgain] = useState(0);
  const jump = useJumpToMessage(threadBox, selected, target, jumpAgain);
  const create = trpc.conversations.getOrCreate.useMutation({
    onSuccess: c => {
      if (c) go(`/chat/${c.id}`);
    },
  });
  const all = query.data || [];
  const q = search.trim().toLowerCase();
  const conversations = all.filter(
    c =>
      tab !== "Requests" &&
      (tab !== "Unread" || (c.unreadCount || 0) > 0) &&
      (!isArtist || tab !== "Contacts" || c.otherUser?.role !== "client") &&
      `${c.otherUser?.name} ${messagePreview(c.lastMessage?.content, c.lastMessage?.messageType)}`
        .toLowerCase()
        .includes(q)
  );
  const leads = requests.requestItems.filter(
    r =>
      // one already looked at is in the conversations too; Requests lists all that still wait
      ((tab === "All" && !seen(r)) || tab === "Requests") &&
      `${r.name} ${r.subject}`.toLowerCase().includes(q)
  );
  // the same requests as postcards above the conversations
  const postcards = requests.requestItems.filter(requestHref).slice(0, 20);
  const now = new Date();
  const hits =
    searching && found.data && foundFor.current
      ? messageSearchRows(found.data, all, foundFor.current, now)
      : [];
  const hitsPending =
    searching &&
    (typedTerm !== term || found.isFetching || found.isPlaceholderData);
  const figure = listFigure(
    all.map(c => ({
      unreadCount: c.unreadCount,
      name: c.otherUser?.name || "Someone",
    })),
    side
  );
  const nextStart = next ? when(next.startTime as unknown as string) : null;
  const loading = query.isLoading || requests.isLoading;
  const failed = query.error || requests.error;

  const list = (
    <section className="tf-msgs-list" aria-label="Conversations">
      <TopBar
        back
        title={selected ? "Messages" : undefined}
        titleAs="h2"
        right={
          isArtist ? (
            <IconButton
              icon="people"
              glass
              label={
                tab === "Contacts" ? "Show all conversations" : "Show contacts"
              }
              aria-pressed={tab === "Contacts"}
              onClick={() => setTab(tab === "Contacts" ? "All" : "Contacts")}
            />
          ) : isSupplier ? undefined : (
            <Button small href="/discover">
              Find an artist
            </Button>
          )
        }
      />
      <Figure caption={figure.caption} as="h1">
        {loading && !all.length ? "Messages" : figure.figure}
      </Figure>
      <div className={search ? "tf-msgs-search has-text" : "tf-msgs-search"}>
        <span className="tf-msgs-search-icon" aria-hidden="true">
          <Icon name="search" size={18} />
        </span>
        <label className="tf-sr" htmlFor="msgs-search">
          Search names and messages
        </label>
        <input
          id="msgs-search"
          className="tf-input"
          type="search"
          autoComplete="off"
          enterKeyHint="search"
          placeholder="Search names and messages"
          value={search}
          onChange={e => setSearch(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Escape" && search) {
              e.preventDefault();
              e.stopPropagation();
              setSearch("");
            }
          }}
        />
        {search ? (
          <IconButton
            icon="close"
            label="Clear search"
            size={18}
            onClick={() => setSearch("")}
          />
        ) : null}
      </div>
      {isArtist ? (
        <Chips
          label="Inbox views"
          scroll
          className="tf-msgs-views"
          options={(tab === "Contacts"
            ? (["All", "Unread", "Requests", "Contacts"] as const)
            : (["All", "Unread", "Requests"] as const)
          ).map(v => v)}
          value={tab}
          onChange={v => v && setTab(v)}
        />
      ) : null}
      {failed ? (
        <Card className="tf-msgs-notice" role="alert">
          <p className="tf-sub">Your messages couldn’t load.</p>
          <Button
            small
            onClick={() => {
              void query.refetch();
              void requests.refetch();
            }}
          >
            Try again
          </Button>
        </Card>
      ) : null}
      {create.error ? (
        <p className="tf-msgs-note" role="status">
          {create.error.data?.code === "FORBIDDEN"
            ? "This conversation can’t be opened yet. It opens once they have sent you a request or a message from their own account."
            : "Couldn’t open that conversation. Please try again."}
        </p>
      ) : null}
      {isArtist &&
      (tab === "All" || tab === "Requests") &&
      !q &&
      postcards.length ? (
        <div className="tf-msgs-postcards">
          <RequestPostcards items={postcards} />
        </div>
      ) : null}
      {isArtist && next && nextStart && tab === "All" && !q ? (
        <Card
          className="tf-msgs-next"
          onClick={() =>
            openSitting({
              appointmentId: next.id,
              conversationId: next.conversationId,
              startsAt: next.startTime as unknown as string,
            })
          }
          aria-label={`Next sitting: ${next.client?.name || next.title}, ${artistTime(nextStart, now, zone)}`}
        >
          <span className="tf-msgs-next-icon" aria-hidden="true">
            <Icon name="calendar" size={20} />
          </span>
          <span className="tf-grow">
            <span className="tf-over">Next sitting</span>
            <b className="tf-clip">{next.client?.name || next.title}</b>
            <small>{artistTime(nextStart, now, zone)}</small>
          </span>
          <Icon name="forward" size={18} />
        </Card>
      ) : null}
      {leads.length > 0 ? (
        <div className="tf-msgs-group">
          <h2 className="tf-msgs-label">
            {tab === "Requests" ? "Requests waiting" : "New requests"}
          </h2>
          <Card flush className="tf-msgs-rows">
            {leads.map(r => (
              <button
                type="button"
                key={`${r.type}-${r.id}`}
                className="tf-msgs-row"
                onClick={() => {
                  const href = requestHref(r);
                  if (href) go(href);
                  else if (r.data?.clientId && user)
                    create.mutate({
                      artistId: user.id,
                      clientId: r.data.clientId,
                    });
                }}
              >
                <AvatarOrb name={r.name} size={48} />
                <span className="tf-msgs-main">
                  <span className="tf-msgs-top">
                    <span className="tf-msgs-name tf-clip">{r.name}</span>
                    <StatusChip tone="waiting">
                      {seen(r) ? "Waiting" : "New"}
                    </StatusChip>
                  </span>
                  <span className="tf-msgs-last">{r.subject}</span>
                </span>
              </button>
            ))}
          </Card>
        </div>
      ) : null}
      {conversations.length ? (
        <Card flush className="tf-msgs-rows">
          {conversations.map(c => {
            const who = c.otherUser?.name || "Conversation";
            const unread = c.unreadCount || 0;
            const line = rowPreview(
              messagePreview(
                c.lastMessage?.content,
                c.lastMessage?.messageType
              ),
              c.lastMessage,
              user?.id
            );
            const isNext =
              isArtist && next && nextStart && next.conversationId === c.id;
            return (
              <Link
                key={c.id}
                href={`/chat/${c.id}`}
                className={[
                  "tf-msgs-row",
                  unread ? "is-unread" : "",
                  selected === c.id ? "is-open" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                aria-current={selected === c.id ? "page" : undefined}
                aria-label={`${who}${unread ? `, ${unread} new` : ""}, ${line}`}
              >
                <AvatarOrb name={who} src={c.otherUser?.avatar} size={48} />
                <span className="tf-msgs-main">
                  <span className="tf-msgs-top">
                    <span className="tf-msgs-name tf-clip">{who}</span>
                    <time className="tf-msgs-time">
                      {listTime(
                        c.lastMessage?.createdAt || c.lastMessageAt,
                        now
                      )}
                    </time>
                  </span>
                  <span className="tf-msgs-mid">
                    <span className="tf-msgs-last">{line}</span>
                    {unread ? (
                      <span className="tf-msgs-unread" aria-hidden="true">
                        {unread > 9 ? "9+" : unread}
                      </span>
                    ) : null}
                  </span>
                  {isNext ? (
                    <span className="tf-msgs-sit">
                      <Icon name="calendar" size={14} />
                      <span className="tf-clip">
                        {artistTime(nextStart!, now, zone)}, next sitting
                      </span>
                    </span>
                  ) : null}
                </span>
              </Link>
            );
          })}
        </Card>
      ) : null}
      {searching ? (
        <div className="tf-msgs-group" aria-busy={hitsPending}>
          <h2 className="tf-msgs-label">Messages</h2>
          {hits.length ? (
            <Card flush className="tf-msgs-rows">
              {hits.map(h => (
                <Link
                  key={h.key}
                  href={h.href}
                  className={
                    selected === h.conversationId && target === h.messageId
                      ? "tf-msgs-row is-open"
                      : "tf-msgs-row"
                  }
                  aria-current={
                    selected === h.conversationId && target === h.messageId
                      ? "page"
                      : undefined
                  }
                  aria-label={h.label}
                  onClick={() => {
                    keptSearch = user?.id
                      ? { userId: user.id, text: search }
                      : null;
                    if (selected === h.conversationId && target === h.messageId)
                      setJumpAgain(n => n + 1);
                  }}
                >
                  <AvatarOrb name={h.name} src={h.avatar} size={48} />
                  <span className="tf-msgs-main">
                    <span className="tf-msgs-top">
                      <span className="tf-msgs-name tf-clip">{h.name}</span>
                      <time className="tf-msgs-time">{h.time}</time>
                    </span>
                    <span className="tf-msgs-last">
                      {h.prefix}
                      {h.parts.map((part, i) =>
                        part.match ? (
                          <mark
                            key={i}
                            style={{
                              background: "transparent",
                              color: "var(--ink)",
                              fontWeight: 650,
                            }}
                          >
                            {part.text}
                          </mark>
                        ) : (
                          <Fragment key={i}>{part.text}</Fragment>
                        )
                      )}
                    </span>
                  </span>
                </Link>
              ))}
            </Card>
          ) : null}
          {found.error && !hitsPending ? (
            <Card className="tf-msgs-notice" role="alert">
              <p className="tf-sub">Message search couldn’t load.</p>
              <Button small onClick={() => void found.refetch()}>
                Try again
              </Button>
            </Card>
          ) : hitsPending && !hits.length ? (
            <p className="tf-msgs-note" role="status">
              Searching your messages…
            </p>
          ) : !hits.length ? (
            <p className="tf-msgs-note" role="status">
              {conversations.length || leads.length
                ? `No messages mention “${typedTerm}”.`
                : `No names or messages match “${typedTerm}”.`}
            </p>
          ) : null}
        </div>
      ) : null}
      {!loading &&
      !failed &&
      !leads.length &&
      !conversations.length &&
      !searching ? (
        <Card className="tf-msgs-empty">
          <p className="tf-sub">
            {q
              ? `No one matches “${search.trim()}”. Try another name.`
              : tab === "Unread"
                ? "No unread messages."
                : tab === "Requests"
                  ? "No requests waiting."
                  : isArtist
                    ? "Your conversations will appear here."
                    : isSupplier
                      ? "Messages from artists about their orders will appear here."
                      : "Your conversations will appear here once you send an artist your idea."}
          </p>
          {!q && !isArtist && !isSupplier ? (
            <Button small href="/discover">
              Find an artist
            </Button>
          ) : null}
        </Card>
      ) : null}
      {loading && !all.length ? (
        <p className="tf-msgs-note" role="status">
          Loading your messages…
        </p>
      ) : null}
    </section>
  );

  return (
    <FlowScreen
      name="messages"
      tourTitle="Messages"
      restoreScroll={!selected}
      className={selected ? "tf-msgs-has-chat" : undefined}
    >
      <div className={selected ? "tf-msgs has-selection" : "tf-msgs"}>
        {list}
        <section
          ref={threadBox}
          className="tf-msgs-thread"
          aria-label="Conversation"
        >
          {selected && target ? (
            <p
              className={jump === "missing" ? "tf-msgs-note" : "tf-sr"}
              role="status"
            >
              {jump === "finding"
                ? "Finding that message…"
                : jump === "found"
                  ? "Showing the message you searched for."
                  : jump === "missing"
                    ? "That message couldn’t be found in this conversation."
                    : ""}
            </p>
          ) : null}
          {selected ? (
            <Thread key={selected} id={selected} />
          ) : (
            <div className="tf-msgs-pick">
              <Icon name="message" size={32} />
              <h2 className="tf-title">Your conversations, in context</h2>
              <p className="tf-sub">
                Choose a conversation to see its messages and open its booking.
              </p>
            </div>
          )}
        </section>
      </div>
    </FlowScreen>
  );
}
