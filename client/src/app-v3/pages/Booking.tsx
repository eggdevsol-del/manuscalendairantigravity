import { conversationMedia } from "../data/messagePresentation";
import { DetailsSheet } from "../components/DetailsSheet";
import { ProjectProgress } from "../components/ProjectProgress";
import { ProjectSittings } from "../components/ProjectSittings";
import {
  nextProjectSitting,
  notConfirmedYet,
  orderedProjectGroups,
} from "../data/projectProgress";
import { SittingCard } from "../components/SittingCard";
import { SessionStage } from "../components/SessionStage";
import { SittingContent } from "../flow/sitting";
import { ProjectHero } from "../components/ProjectHero";
import { projectKey, projectSessions } from "../data/projectSessions";
import { projectTitle } from "../design/lockHome";
import { cardTotalWords } from "@shared/cardTotalWords";

/** A payment's amount. A client reads what their card was charged, or got back, with its booking fee named;
 *  the artist reads their own part, as before. */
function Charged({
  entry: { amountCents, platformFeeCents },
  client,
}: {
  entry: { amountCents: number; platformFeeCents?: number | null };
  client: boolean;
}) {
  const fee = client ? platformFeeCents || 0 : 0;
  return (
    <strong>
      {money(amountCents + fee)}
      {fee ? (
        <small className="v3-charged-fee">
          includes {money(Math.abs(fee))} booking fee
        </small>
      ) : null}
    </strong>
  );
}
/** A project's name: the first real one given, or "Tattoo project". Placeholders such as "N/A" don't count. */
const nameOf = (...names: (string | null | undefined)[]) =>
  projectTitle(...names) ?? "Tattoo project";
import { useState, useEffect, useRef } from "react";
import { useRoute, useSearch, useLocation } from "wouter";
import {
  CheckCircle2,
  Circle,
  CalendarDays,
  MapPin,
  MessageCircle,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { isConversationClient } from "@/features/chat/conversationRole";
import { useNav } from "../flow/nav";
import { SheetShell } from "@/components/ui/overlays/sheet-shell";
import { FormsSheet } from "../flow/client/FormsSheet";
import { ClientAftercare } from "../flow/client/ClientAftercare";
import { fmtWhen } from "../flow/client/bookingView";
import { ZoneNote } from "../flow/pay/ZoneNote";
import { sittingZone } from "../flow/thread/threadData";
import { SessionPlanCheckoutSheet } from "./Checkout";
import { BalanceCheckoutSheet } from "./Checkout";
import {
  bookingDate,
  formLabel,
  money,
  instant,
  readerElsewhere,
  statusLabel,
  zoneName,
} from "@/features/workspace/bookingPresentation";
import {
  SittingDate,
  Action,
  ActionLink,
  Feedback,
  Panel,
  Row,
  Screen,
  Section,
  Status,
} from "../design/primitives";
import { Thread } from "./Thread";

export default function Booking() {
  const [, params] = useRoute("/projects/:id");
  const id = Number(params?.id);
  const search = useSearch();
  const { user } = useAuth();
  const query = trpc.projects.summary.useQuery(
    { conversationId: id },
    { enabled: id > 0 }
  );
  const selectedId = Number(new URLSearchParams(search).get("session"));
  const groups = orderedProjectGroups(query.data?.sessions || []);
  const arrived = useRef<number | null>(null);
  const keys = groups.map(g => projectKey(g[0]));
  for (const plan of query.data?.plans || []) {
    if (
      (plan.paymentState ||
        (plan.requiresDeposit ?? plan.status === "pending")) &&
      !keys.includes(`plan:${plan.id}`)
    )
      keys.push(`plan:${plan.id}`);
  }
  if (query.data && !keys.length) keys.push("request");
  const selected = query.data?.sessions.find(s => s.id === selectedId);
  const requestedProject = new URLSearchParams(search).get("project");
  const focusedKey = selected
    ? projectKey(selected)
    : requestedProject && keys.includes(requestedProject)
      ? requestedProject
      : keys[0];
  useEffect(() => {
    if (!query.data || arrived.current === id) return;
    arrived.current = id;
    if (selectedId || requestedProject)
      document
        .getElementById(`project-${focusedKey}`)
        ?.scrollIntoView({ block: "start" });
  }, [query.data, selectedId, focusedKey, requestedProject, id]);
  return (
    <Screen
      title={nameOf(
        selected?.projectName,
        query.data?.sessions.find(s => projectKey(s) === focusedKey)
          ?.projectName,
        query.data?.plans.find(p => `plan:${p.id}` === focusedKey)?.projectName
      )}
      subtitle={
        user?.role === "client"
          ? query.data?.artist?.name
          : query.data?.client?.name
      }
      back={user?.role === "client" ? "/bookings" : "/conversations"}
      wide
    >
      <Feedback
        loading={query.isLoading}
        error={query.error}
        onRetry={() => query.refetch()}
      />
      {!(id > 0) && (
        <Feedback empty="This booking link is invalid. Open your bookings to choose a session." />
      )}
      {query.data && selectedId > 0 && !selected && (
        <Feedback empty="This sitting is no longer available. Your other projects are below." />
      )}
      <div className="ivory-project-list simple-project-workspace">
        {keys
          .filter(key => key === focusedKey)
          .map(key => (
            <section id={`project-${key}`} key={`${id}:${key}`}>
              <BookingProject projectId={key} focused={key === focusedKey} />
            </section>
          ))}
      </div>
      {keys.length > 1 && (
        <Section title="Other projects">
          {keys
            .filter(key => key !== focusedKey)
            .map(key => (
              <Row
                key={key}
                title={nameOf(
                  query.data?.sessions.find(s => projectKey(s) === key)
                    ?.projectName,
                  query.data?.plans.find(p => `plan:${p.id}` === key)
                    ?.projectName
                )}
                href={`/projects/${id}?project=${encodeURIComponent(key)}`}
              />
            ))}
        </Section>
      )}
    </Screen>
  );
}

export function BookingProject({
  projectId,
  focused,
  conversationId,
  embedded = false,
}: {
  projectId: string;
  focused: boolean;
  conversationId?: number;
  embedded?: boolean;
}) {
  const [, params] = useRoute("/projects/:id");
  const id = conversationId || Number(params?.id);
  const search = useSearch();
  const [, go] = useLocation();
  const nav = useNav();
  const [inlineSearch, setInlineSearch] = useState("");
  const qs = new URLSearchParams(embedded ? inlineSearch : search);
  const selectedId = focused ? Number(qs.get("session")) || null : null;
  const active = focused ? qs.get("view") : null;
  const tab =
    active === "Messages" || active === "Files" || active === "Payments"
      ? active
      : "Overview";
  const { user } = useAuth();
  const query = trpc.projects.summary.useQuery(
    { conversationId: id },
    { enabled: id > 0 }
  );
  const client = isConversationClient(user, query.data?.client?.id);
  const artistZone = query.data?.artistTimeZone;
  // every sitting carries the clock this person reads it on, so all of the page below says one time: the
  // artist's saved zone for the artist, the sitting's own for the client
  const data = query.data && {
    ...query.data,
    sessions: query.data.sessions
      .filter(s => projectKey(s) === projectId)
      .map(s => ({
        ...s,
        timeZone: sittingZone(
          client ? "client" : "artist",
          s.timeZone,
          artistZone
        ),
      })),
    plans: query.data.plans.filter(p => `plan:${p.id}` === projectId),
  };
  /** ", Sydney time" for a client whose own device is on another clock. */
  const clock = (timeZone: string) =>
    client && readerElsewhere(timeZone) ? `, ${zoneName(timeZone)}` : "";
  /** When a payment was made, on the artist's clock for both sides: it may be for several sittings. */
  const paidAt = (createdAt: string) => {
    const zone = sittingZone("artist", null, artistZone);
    return `${bookingDate(createdAt, zone)}${clock(zone)}`;
  };
  const session = selectedId
    ? data?.sessions.find(s => s.id === selectedId)
    : data?.sessions.find(
        s =>
          !["cancelled", "completed", "no-show"].includes(s.status) &&
          instant(s.endsAt) > new Date()
      ) || data?.sessions.at(-1);
  const [editingName, setEditingName] = useState<number | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const saveName = trpc.projects.setProjectName.useMutation({
    onSuccess: async () => {
      await query.refetch();
      setEditingName(null);
    },
  });
  const [collapsedSitting, setCollapsedSitting] = useState<number | null>(null);
  const [sign, setSign] = useState(false),
    [balance, setBalance] = useState(false);
  const [plan, setPlan] = useState<number | null>(null);
  const forms = trpc.forms.getPendingForms.useQuery(
    { appointmentId: session?.id },
    { enabled: client && focused && !!session }
  );
  const formAction = useRef("");
  useEffect(() => {
    const key = `${id}:${session?.id}`;
    if (
      focused &&
      qs.get("action") === "forms" &&
      forms.data?.length &&
      formAction.current !== key
    ) {
      formAction.current = key;
      (setCollapsedSitting(session?.id || null), setSign(true));
    }
  }, [search, id, session?.id, forms.data, focused]);
  const siblings = projectSessions(data?.sessions || [], session);
  // A returning client's new proposal must remain reachable before sessions exist.
  const pending =
    data?.plans.filter(
      p =>
        (!session || p.id === session.sessionPlanId) &&
        (p.paymentState || (p.requiresDeposit ?? p.status === "pending"))
    ) || [];
  const selectedKey = projectId === "request" ? null : projectId;
  const briefs = (data?.briefs || []).filter(
    b => !selectedKey || b.projectKeys?.includes(selectedKey)
  );
  const unassignedBriefs = (data?.briefs || []).filter(
    b => !b.projectKeys?.length
  );
  const unassignedHistory = (data?.history || []).filter(
    h => !h.projectKeys?.length
  );
  const history = (data?.history || []).filter(
    h => !selectedKey || h.projectKeys?.includes(selectedKey)
  );
  const [filesOpen, setFilesOpen] = useState(tab === "Files");
  const referenceMessages = trpc.messages.references.useQuery(
    { conversationId: id },
    { enabled: id > 0 && filesOpen }
  );
  const conversationReferences = conversationMedia(
    referenceMessages.data || []
  );

  const [paymentsOpen, setPaymentsOpen] = useState(tab === "Payments");
  useEffect(() => {
    if (tab === "Files") setFilesOpen(true);
    if (tab === "Payments") setPaymentsOpen(true);
  }, [tab]);
  const refresh = () => {
    void query.refetch();
    if (client) void forms.refetch();
  };
  const navigate = (view: string, sessionId = session?.id) => {
    const q = new URLSearchParams();
    q.set("project", projectId);
    if (sessionId) q.set("session", String(sessionId));
    if (view !== "Overview") q.set("view", view);
    if (embedded) setInlineSearch(q.toString());
    else go(`/projects/${id}?${q}`);
  };
  /** Back to the page Messages was opened from; opened by a link, this page without them. */
  const closeMessages = () => {
    if (embedded) navigate("Overview");
    else if (!nav?.cameFrom(`/projects/${id}`) || !nav.step()) {
      const q = new URLSearchParams(search);
      q.delete("view");
      go(`/projects/${id}?${q}`, { replace: true });
    }
  };
  const overview = data && (
    <div className="v3-grid">
      <div className="v3-stack">
        {client &&
          pending.map(p => (
            <Panel tone="attention" key={p.id}>
              <h2>{projectTitle(p.projectName) ?? "Review your quote"}</h2>
              <p>
                {p.paymentState
                  ? "Your payment is being checked. Do not pay again while we confirm the booking."
                  : "Review the dates, terms and deposit to secure your booking."}
              </p>
              <Action onClick={() => setPlan(p.id)}>
                {p.paymentState ? (
                  "Check payment confirmation"
                ) : (
                  <>Review deposit: {cardTotalWords(p.depositCents)}</>
                )}
              </Action>
            </Panel>
          ))}
        {session && !client ? (
          <>
            <div className="tf-root">
              <SittingContent
                sitting={{
                  appointmentId: session.id,
                  conversationId: id,
                  startsAt: session.startsAt,
                }}
                inPage
                messageHref={`/projects/${id}?project=${encodeURIComponent(projectId)}&session=${session.id}&view=Messages`}
              />
            </div>
            {data.location && <Row title={data.location} icon={<MapPin />} />}
          </>
        ) : session ? (
          <>
            <SessionStage session={session} clientName={data.client?.name} />
            <div>
              <Status
                tone={
                  session.status === "confirmed" ||
                  session.status === "completed"
                    ? "success"
                    : session.status === "cancelled"
                      ? "danger"
                      : "warning"
                }
              >
                {statusLabel(session.status)}
              </Status>
            </div>
            <Row
              title={bookingDate(session.startsAt, session.timeZone)}
              detail={`Times in ${session.timeZone.replaceAll("_", " ")}`}
              icon={<CalendarDays />}
            />
            {data.location && <Row title={data.location} icon={<MapPin />} />}
            <Section title="Ready for the session">
              <Row
                title={
                  session.paidCents > 0
                    ? "Payment received"
                    : "Payment outstanding"
                }
                detail={money(session.paidCents)}
                icon={session.paidCents > 0 ? <CheckCircle2 /> : <Circle />}
                onClick={() => navigate("Payments")}
              />
              {data.forms
                .filter(f => f.appointmentId === session.id)
                .map(f => (
                  <Row
                    key={f.id}
                    title={f.title}
                    detail={formLabel(f.status)}
                    icon={f.status === "signed" ? <CheckCircle2 /> : <Circle />}
                    onClick={
                      client && f.status !== "signed"
                        ? () => (
                            setCollapsedSitting(session?.id || null),
                            setSign(true)
                          )
                        : undefined
                    }
                  />
                ))}
              {!data.forms.some(f => f.appointmentId === session.id) && (
                <p className="v3-muted">No forms attached to this session.</p>
              )}
              {client && !!forms.data?.length && (
                <Action
                  onClick={() => (
                    setCollapsedSitting(session?.id || null),
                    setSign(true)
                  )}
                >
                  Complete your consent forms
                </Action>
              )}
              <Feedback error={forms.error} onRetry={() => forms.refetch()} />
            </Section>
          </>
        ) : (
          <Panel>
            <h2>Your request is with your artist</h2>
            <p>
              Your quote and appointment details will appear here when ready.
            </p>
          </Panel>
        )}
        {briefs.length > 0 && (
          <Section title="Project design notes">
            <p className="v3-muted">
              These references are linked to this tattoo project.
            </p>
            {briefs.map(b => (
              <div key={b.id} className="v3-stack">
                <p style={{ whiteSpace: "pre-wrap" }}>
                  {b.description || "Discuss your design in Messages."}
                </p>
                {b.placement && (
                  <p className="v3-muted">Placement: {b.placement}</p>
                )}
              </div>
            ))}
          </Section>
        )}
        {session?.status === "completed" && !client && (
          <Aftercare appointmentId={session.id} />
        )}
        {/* a confirmed sitting still to come shows the plan ahead (the server says which) */}
        {(session?.status === "completed" || session?.status === "confirmed") &&
          client && (
            <ClientAftercare
              key={session.id}
              appointmentId={session.id}
              conversationId={id}
              openOnArrival={focused && qs.get("action") === "aftercare"}
              artistName={data.artist?.name}
              caption={`${nameOf(session.projectName)}, ${fmtWhen(session.startsAt, session.timeZone).replace(/,[^,]*$/, "")}`}
            />
          )}
      </div>
      <aside className="v3-stack">
        {session && client && (
          <Section title="Payment · AUD">
            <dl className="v3-facts">
              <div>
                <dt>Session estimate</dt>
                <dd>{money(session.estimateCents)}</dd>
              </div>
              <div>
                <dt>Recorded paid</dt>
                <dd>{money(session.paidCents)}</dd>
              </div>
              <div>
                <dt>Balance due</dt>
                <dd>{money(session.remainingCents)}</dd>
              </div>
            </dl>
            {client && session.pendingRequest && (
              <ActionLink
                tone="primary"
                href={`/pay/${session.pendingRequest.token}`}
              >
                Review request:{" "}
                {cardTotalWords(session.pendingRequest.amountCents)}
              </ActionLink>
            )}
            {client &&
              !session.pendingRequest &&
              session.remainingCents > 0 &&
              !["cancelled", "no-show"].includes(session.status) && (
                <Action
                  onClick={() => (
                    setCollapsedSitting(session?.id || null),
                    setBalance(true)
                  )}
                >
                  Review balance: {cardTotalWords(session.remainingCents)}
                </Action>
              )}
          </Section>
        )}
        {/* the artist's sitting has its own Message */}
        {(client || !session) && (
          <ActionLink
            href={`/projects/${id}?project=${encodeURIComponent(projectId)}&${session ? `session=${session.id}&` : ""}view=Messages`}
          >
            <MessageCircle />
            Message{" "}
            {client
              ? data.artist?.name || "your artist"
              : data.client?.name || "client"}
          </ActionLink>
        )}
        {client && <EarlierAppointment conversationId={id} />}
      </aside>
    </div>
  );
  const projectForms =
    data?.forms.filter(
      f =>
        siblings.some(
          s =>
            s.id === f.appointmentId &&
            !["cancelled", "no-show", "completed"].includes(s.status)
        ) && f.status !== "signed"
    ) || [];
  return (
    <Panel className="ivory-project-card">
      {data && (
        <>
          {siblings.length > 0 && (
            <ProjectHero
              conversationId={id}
              title={nameOf(session?.projectName, data.plans[0]?.projectName)}
              person={
                (client ? data.artist?.name : data.client?.name) ||
                (client ? "your artist" : "Client")
              }
              sittings={siblings}
            />
          )}
          <div className="ivory-project-heading">
            <h2>{nameOf(session?.projectName, data.plans[0]?.projectName)}</h2>
            {!client && (session?.sessionPlanId || data.plans.length === 1) && (
              <Action
                tone="quiet"
                onClick={() => {
                  setEditingName(session?.sessionPlanId || data.plans[0].id);
                  setNameDraft(
                    projectTitle(
                      session?.projectName,
                      data.plans[0]?.projectName
                    ) ?? ""
                  );
                  saveName.reset();
                }}
              >
                Edit project name
              </Action>
            )}
            {!!siblings.length && <ProjectProgress sittings={siblings} />}
            <div className="ivory-project-actions">
              {client &&
                siblings
                  .filter(s => s.pendingRequest)
                  .map(s => (
                    <ActionLink
                      key={s.id}
                      href={`/pay/${s.pendingRequest!.token}`}
                      tone="primary"
                    >
                      Sitting {s.sessionIndex || siblings.indexOf(s) + 1}:
                      review request,{" "}
                      {cardTotalWords(s.pendingRequest!.amountCents)}
                    </ActionLink>
                  ))}
              {client && projectForms.length > 0 && (
                <ActionLink
                  href={`/projects/${id}?session=${projectForms[0].appointmentId}&action=forms`}
                  tone="secondary"
                >
                  Complete consent forms · {projectForms.length}
                </ActionLink>
              )}
            </div>
          </div>
          {nextProjectSitting(siblings) &&
            (() => {
              const next = nextProjectSitting(siblings)!;
              return (
                <Panel tone="next" className="simple-next">
                  <div className="simple-between">
                    <span className="simple-eyebrow">Next sitting</span>
                    <Status>
                      {notConfirmedYet(next)
                        ? "Not confirmed yet"
                        : next.rescheduled
                          ? "Rescheduled"
                          : statusLabel(next.status)}
                    </Status>
                  </div>
                  <h2>
                    <SittingDate
                      label={bookingDate(next.startsAt, next.timeZone)}
                    />
                  </h2>
                  {client && (
                    <ZoneNote timeZone={next.timeZone} className="v3-muted" />
                  )}

                  <p>{money(next.remainingCents)} remaining</p>
                  <div className="simple-action-pair">
                    <Action
                      onClick={() => {
                        setCollapsedSitting(null);
                        navigate("Overview", next.id);
                      }}
                    >
                      Details
                    </Action>
                    <ActionLink tone="secondary" href={`/chat/${id}`}>
                      Message
                    </ActionLink>
                  </div>
                </Panel>
              );
            })()}
          <div className="simple-project-details">
            {siblings.length > 0 && (
              <ProjectSittings
                sittings={siblings}
                selectedId={selectedId}
                render={(s, i) => (
                  <SittingCard
                    inline={embedded}
                    headerClassName="v3-row"
                    title={`Sitting ${s.sessionIndex || i + 1} · ${statusLabel(s.status)}${s.rescheduled ? " · Rescheduled" : ""}`}
                    detail={`${bookingDate(s.startsAt, s.timeZone)}${clock(s.timeZone)}`}
                    expanded={
                      !sign &&
                      !balance &&
                      tab === "Overview" &&
                      !!selectedId &&
                      s.id === session?.id &&
                      collapsedSitting !== s.id
                    }
                    onExpandedChange={open => {
                      setCollapsedSitting(open ? null : s.id);
                      if (open) navigate("Overview", s.id);
                    }}
                  >
                    {s.id === session?.id && overview}
                  </SittingCard>
                )}
              />
            )}
            <SheetShell
              isOpen={tab === "Messages"}
              // it is named in the address, so it already has a history entry: Back steps over it
              trapBack={embedded}
              onClose={closeMessages}
              title="Project messages"
            >
              {tab === "Messages" && <Thread id={id} />}
            </SheetShell>
            {tab === "Overview" && siblings.length === 0 && overview}
            <DetailsSheet
              inline={embedded}
              open={filesOpen}
              onOpenChange={setFilesOpen}
              className="ivory-project-resource"
              title={<> Design & references </>}
            >
              <Section title="Photos shared in this conversation">
                <p className="v3-muted">
                  Shared across this conversation; these photos are not
                  automatically assigned to a particular project.
                </p>
                <Feedback
                  loading={referenceMessages.isLoading}
                  error={referenceMessages.error}
                  onRetry={() => referenceMessages.refetch()}
                />
                <div className="v3-file-grid">
                  {conversationReferences.map(url => (
                    <a key={url} href={url} target="_blank" rel="noreferrer">
                      <img src={url} alt="Shared reference" loading="lazy" />
                    </a>
                  ))}
                </div>
              </Section>
              <Section title="Project reference images">
                {briefs.map(b => (
                  <div key={b.id}>
                    <p style={{ whiteSpace: "pre-wrap" }}>{b.description}</p>
                    {b.placement && (
                      <p className="v3-muted">Placement: {b.placement}</p>
                    )}
                  </div>
                ))}
                {!briefs.some(b => b.images.length) && (
                  <Feedback empty="No references are linked to this project yet. Older, unassigned references remain available in Messages." />
                )}
                <div className="v3-file-grid">
                  {briefs
                    .flatMap(b => b.images)
                    .map((url, i) => (
                      <a
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        key={`${url}-${i}`}
                      >
                        <img
                          src={url}
                          alt={`Design reference ${i + 1}`}
                          loading="lazy"
                        />
                      </a>
                    ))}
                </div>
                {!!unassignedBriefs.length && selectedKey && (
                  <DetailsSheet
                    inline={embedded}
                    title={<>Older conversation references · unassigned</>}
                  >
                    <p className="v3-muted">
                      These references have no verified project link and may
                      concern a different tattoo.
                    </p>
                    {unassignedBriefs.map(b => (
                      <div key={b.id}>
                        <p>{b.description}</p>
                        <div className="v3-file-grid">
                          {b.images.map((url, i) => (
                            <a
                              key={`${url}-${i}`}
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              <img
                                src={url}
                                alt={`Unassigned reference ${i + 1}`}
                                loading="lazy"
                              />
                            </a>
                          ))}
                        </div>
                      </div>
                    ))}
                  </DetailsSheet>
                )}
                <ActionLink
                  href={`/projects/${id}?project=${encodeURIComponent(projectId)}&${session ? `session=${session.id}&` : ""}view=Messages`}
                  tone="quiet"
                >
                  Share photos in Messages
                </ActionLink>
              </Section>
            </DetailsSheet>
            <DetailsSheet
              inline={embedded}
              open={paymentsOpen}
              onOpenChange={setPaymentsOpen}
              className="ivory-project-resource"
              title={<> Payments </>}
            >
              <Section title="Project payment history · AUD">
                <p className="v3-muted">
                  Session totals can include imported payments without a linked
                  transaction.
                </p>
                {!history.length && (
                  <Feedback empty="No linked transactions recorded." />
                )}
                {!!unassignedHistory.length && selectedKey && (
                  <DetailsSheet
                    inline={embedded}
                    title={<>Other conversation transactions · unassigned</>}
                  >
                    <p className="v3-muted">
                      These transactions have no verified project link. They are
                      not included as this project’s payments.
                    </p>
                    {unassignedHistory.map(h => (
                      <Row
                        key={h.id}
                        title={statusLabel(h.type)}
                        detail={h.createdAt && paidAt(h.createdAt)}
                        trailing={<Charged entry={h} client={client} />}
                      />
                    ))}
                  </DetailsSheet>
                )}
                <div className="v3-payment-history">
                  {history.map(h => {
                    const linked = data.sessions.filter(s =>
                      h.sittingIds?.includes(s.id)
                    );
                    const names = [
                      ...new Set(
                        h.projectKeys.map(key =>
                          nameOf(
                            data.sessions.find(s => projectKey(s) === key)
                              ?.projectName,
                            data.plans.find(p => `plan:${p.id}` === key)
                              ?.projectName
                          )
                        )
                      ),
                    ];
                    const indices = [
                      ...new Set(
                        linked
                          .map(s => s.sessionIndex)
                          .filter((n): n is number => !!n)
                      ),
                    ].sort((a, b) => a - b);
                    const sitting =
                      linked.length && indices.length === linked.length
                        ? `${indices.length === 1 ? "Sitting" : "Sittings"} ${indices.join(", ")}`
                        : linked.length === 1
                          ? "Sitting"
                          : h.projectKeys.length
                            ? "Project payment"
                            : "Unassigned payment";
                    const label = [sitting, ...names].join(" · ");
                    const detail = [
                      statusLabel(h.type),
                      h.method,
                      h.createdAt && paidAt(h.createdAt),
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <Row
                        key={h.id}
                        title={<span title={label}>{label}</span>}
                        detail={<span title={detail}>{detail}</span>}
                        trailing={<Charged entry={h} client={client} />}
                      />
                    );
                  })}
                </div>
              </Section>
            </DetailsSheet>
          </div>
        </>
      )}
      <SheetShell
        isOpen={editingName !== null}
        onClose={() => setEditingName(null)}
        title="Project name"
      >
        <form
          className="v3-form"
          onSubmit={event => {
            event.preventDefault();
            if (editingName && nameDraft.trim())
              saveName.mutate({
                sessionPlanId: editingName,
                name: nameDraft.trim(),
              });
          }}
        >
          <label htmlFor="project-name">Name this tattoo design</label>
          <input
            id="project-name"
            value={nameDraft}
            maxLength={60}
            required
            onChange={event => setNameDraft(event.target.value)}
          />
          <p>
            Use the design or subject so your client can recognise the project.
          </p>
          {saveName.error && <p role="alert">{saveName.error.message}</p>}
          <Action
            type="submit"
            disabled={saveName.isPending || !nameDraft.trim()}
          >
            {saveName.isPending ? "Saving…" : "Save name"}
          </Action>
        </form>
      </SheetShell>
      {client && (
        <FormsSheet
          open={sign}
          onClose={() => {
            setSign(false);
            setCollapsedSitting(null);
            refresh();
          }}
          appointmentId={session?.id ?? null}
          artistName={data?.artist?.name}
          sittingLine={
            session
              ? `${session.sessionTotal && session.sessionTotal > 1 ? `Sitting ${session.sessionIndex} of ${session.sessionTotal}, ` : ""}${fmtWhen(session.startsAt, session.timeZone)}${clock(session.timeZone)}`
              : null
          }
          onSigned={refresh}
        />
      )}
      {plan && (
        <SessionPlanCheckoutSheet
          sessionPlanId={plan}
          conversationId={id}
          onClose={() => {
            setPlan(null);
            refresh();
          }}
        />
      )}
      {session && (
        <BalanceCheckoutSheet
          open={balance}
          onClose={() => {
            setBalance(false);
            setCollapsedSitting(null);
            refresh();
          }}
          appointmentId={session.id}
          balanceDueCents={session.remainingCents}
          artistName={data?.artist?.name || "Your artist"}
          projectName={nameOf(session.projectName)}
        />
      )}
    </Panel>
  );
}
function EarlierAppointment({ conversationId }: { conversationId: number }) {
  const join = trpc.waitlist.join.useMutation();
  return (
    <DetailsSheet className="v3-divider" title={<> Earlier-time offers </>}>
      <p className="v3-muted">
        If an earlier time opens, your artist can offer it to you. Your booking
        stays as it is unless you take one.
      </p>
      <Action
        tone="secondary"
        disabled={join.isPending || join.isSuccess}
        onClick={() => join.mutate({ conversationId })}
      >
        {join.isSuccess ? "Earlier time is on" : "Turn on Earlier time"}
      </Action>
      {join.error && <p role="alert">{join.error.message}</p>}
    </DetailsSheet>
  );
}
function Aftercare({ appointmentId }: { appointmentId: number }) {
  const query = trpc.aftercare.getForBooking.useQuery({ appointmentId });
  if (!query.data?.template)
    return <Feedback error={query.error} onRetry={() => query.refetch()} />;
  return (
    <Section title="Your aftercare">
      <Panel>
        <h3>{query.data.template.name}</h3>
        {query.data.template.phases?.map((phase: any) => (
          <Row
            key={phase.id}
            title={phase.label}
            detail={phase.instruction}
            icon={<span className="v3-step-number">{phase.fromDay}</span>}
          />
        ))}
      </Panel>
    </Section>
  );
}
