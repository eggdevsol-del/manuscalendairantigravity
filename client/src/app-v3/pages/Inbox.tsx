import { useState } from "react";
import { Link, useLocation, useRoute } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { useConversations } from "@/hooks/useConversations";
import { useInboxRequests } from "@/features/chat/hooks/useInboxRequests";
import { useArtistReferral } from "@/features/chat/useArtistReferral";
import { trpc } from "@/lib/trpc";
import { messagePreview } from "../data/messagePresentation";
import { RequestPostcards } from "../design/LockParts";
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
import { openSitting } from "../flow/sitting";
import {
  dayTime,
  listFigure,
  listTime,
  rowPreview,
  when,
} from "../flow/thread";
import { Thread } from "./Thread";

type View = "All" | "Unread" | "Enquiries" | "Contacts";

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
  const side = isArtist ? "artist" : "client";
  const query = useConversations();
  const day = trpc.dashboard.getArtistOverview.useQuery(
    { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    { enabled: isArtist }
  );
  const next = day.data?.nextAppointment;
  const requests = useInboxRequests();
  // new booking requests as postcards above the conversations
  const newLeads = trpc.funnel.getLeads.useQuery(
    { status: "new", limit: 20, offset: 0 },
    { enabled: isArtist }
  );
  useArtistReferral();
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<View>("All");
  const create = trpc.conversations.getOrCreate.useMutation({
    onSuccess: c => {
      if (c) go(`/chat/${c.id}`);
    },
  });
  const all = query.data || [];
  const q = search.trim().toLowerCase();
  const conversations = all.filter(
    c =>
      tab !== "Enquiries" &&
      (tab !== "Unread" || (c.unreadCount || 0) > 0) &&
      (!isArtist || tab !== "Contacts" || c.otherUser?.role !== "client") &&
      `${c.otherUser?.name} ${messagePreview(c.lastMessage?.content, c.lastMessage?.messageType)}`
        .toLowerCase()
        .includes(q)
  );
  const leads = requests.requestItems.filter(
    r =>
      (tab === "All" || tab === "Enquiries") &&
      `${r.name} ${r.subject}`.toLowerCase().includes(q)
  );
  const now = new Date();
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
          ) : (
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
          Search conversations
        </label>
        <input
          id="msgs-search"
          className="tf-input"
          type="search"
          autoComplete="off"
          enterKeyHint="search"
          placeholder="Search names"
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
            ? (["All", "Unread", "Enquiries", "Contacts"] as const)
            : (["All", "Unread", "Enquiries"] as const)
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
      (tab === "All" || tab === "Enquiries") &&
      !q &&
      !!newLeads.data?.leads.length ? (
        <div className="tf-msgs-postcards">
          <RequestPostcards
            leads={newLeads.data.leads as Record<string, unknown>[]}
          />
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
          aria-label={`Next sitting: ${next.client?.name || next.title}, ${dayTime(nextStart, now)}`}
        >
          <span className="tf-msgs-next-icon" aria-hidden="true">
            <Icon name="calendar" size={20} />
          </span>
          <span className="tf-grow">
            <span className="tf-over">Next sitting</span>
            <b className="tf-clip">{next.client?.name || next.title}</b>
            <small>{dayTime(nextStart, now)}</small>
          </span>
          <Icon name="forward" size={18} />
        </Card>
      ) : null}
      {leads.length > 0 ? (
        <div className="tf-msgs-group">
          <h2 className="tf-msgs-label">New requests</h2>
          <Card flush className="tf-msgs-rows">
            {leads.map(r => (
              <button
                type="button"
                key={`${r.type}-${r.id}`}
                className="tf-msgs-row"
                onClick={() => {
                  if (r.leadId) go(`/lead/${r.leadId}`);
                  else if (r.data?.conversationId)
                    go(`/chat/${r.data.conversationId}?consultationId=${r.id}`);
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
                    <StatusChip tone="waiting">New</StatusChip>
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
                        {dayTime(nextStart!, now)}, next sitting
                      </span>
                    </span>
                  ) : null}
                </span>
              </Link>
            );
          })}
        </Card>
      ) : null}
      {!loading && !failed && !leads.length && !conversations.length ? (
        <Card className="tf-msgs-empty">
          <p className="tf-sub">
            {q
              ? `No one matches “${search.trim()}”. Try another name.`
              : tab === "Unread"
                ? "No unread messages."
                : tab === "Enquiries"
                  ? "No enquiries waiting."
                  : isArtist
                    ? "Your conversations will appear here."
                    : "Your conversations will appear here once you send an artist your idea."}
          </p>
          {!q && !isArtist ? (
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
        <section className="tf-msgs-thread" aria-label="Conversation">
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
