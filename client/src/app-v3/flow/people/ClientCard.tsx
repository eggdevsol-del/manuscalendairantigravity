import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { trpc } from "@/lib/trpc";
import {
  formLabel,
  instant,
  statusLabel,
} from "@/features/workspace/bookingPresentation";
import {
  CLIENT_DETAILS_PENDING,
  CLIENT_NOTES_PENDING,
  isForbidden,
} from "../../design/ClientNotes";
import { Button, Card, Chip, Row, StatusLine, TextField } from "../controls";
import { Money } from "../Figure";
import { Icon } from "../icons";
import { toast, undoPill } from "../Toast";
import { formatAud, formatAudShort } from "../money";
import { AvatarOrb, Ring } from "../Ring";
import { FlowSheet, SheetFoot } from "../Sheet";
import { readableError, useConfirmed } from "../useConfirmed";
import { useArtistZone } from "../home/useArtistZone";
import { fmtDate, fmtDay } from "../home/zoneTime";
import { openQuote } from "../quote";
import { openSitting } from "../sitting";
import { SavedTick, useSavedTick } from "../settings/SavedTick";
import { onPersonRemoved } from "./AddPersonSheet";
import { GlanceStrip } from "./ClientGlance";
import { whenLabel } from "../scheduling";
import type { ClientGlance } from "@shared/clientGlance";
import type { ConversationSummary } from "@shared/conversationSummary";
import {
  TAG_MAX,
  cleanTag,
  projectText,
  sameTag,
  tagChoices,
  type PersonInput,
  type PersonSummary,
} from "./peopleData";
import "./people.css";

type Row = Record<string, any>;

export interface ClientCardProps {
  /** The client shown. Kept by the caller while the sheet falls closed. */
  clientId: string | null;
  open: boolean;
  onClose: () => void;
  /** Their entry in the client list, which says whether their details are open to the artist. */
  listed?: (PersonInput & { email?: string | null }) | null;
  /** Their sittings, read from the calendar. */
  summary?: PersonSummary | null;
  /** The calendar row of a sitting, to open the Sitting sheet without a second lookup. */
  rowOf?: (appointmentId: number) => Row | null;
  /** A name to show until their records arrive, such as the one just typed to add them. */
  name?: string | null;
  /** The calendar has been read. Until then the card reads the next sitting from their own record. */
  calendarReady?: boolean;
  /** Add a history entry while open (a router kept in memory). */
  trapBack?: boolean;
}

/* A note typed but not added yet is kept per client while the app is open, so closing the card,
   or going to Message, does not lose it. */
const drafts = new Map<string, string>();
/** Forget kept note drafts (tests). */
export function resetNoteDrafts() {
  drafts.clear();
}

/** The client card: who they are, what they have paid, their next sitting, notes, Message and Book in. */
export function ClientCard({
  clientId,
  open,
  onClose,
  listed,
  summary,
  rowOf,
  name,
  calendarReady = true,
  trapBack,
}: ClientCardProps) {
  // someone just added is not in the client list yet: their own record has their name
  const [loaded, setLoaded] = useState<{ id: string; name: string } | null>(
    null
  );
  const loadedName = loaded && loaded.id === clientId ? loaded.name : null;
  // taken back by Undo just after they were added: their card has nothing left to show
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(
    () =>
      onPersonRemoved(id => {
        if (open && id === clientId) closeRef.current();
      }),
    [clientId, open]
  );
  return (
    <FlowSheet
      open={open && !!clientId}
      onClose={onClose}
      title={loadedName || listed?.name || summary?.name || name || "Client"}
      tall
      trapBack={trapBack}
      className="tf-sheet--client-card"
    >
      {clientId ? (
        <ClientCardBody
          key={clientId}
          clientId={clientId}
          listed={listed}
          summary={summary}
          rowOf={rowOf}
          calendarReady={calendarReady}
          onName={name => setLoaded({ id: clientId, name })}
        />
      ) : null}
    </FlowSheet>
  );
}

interface Session {
  id: number;
  title?: string | null;
  projectName?: string | null;
  startTime: string | Date;
  timeZone?: string | null;
  status: string;
  conversationId?: number | null;
  paidCents: number;
}
interface Note {
  id: string | number;
  note?: string | null;
  createdAt?: string | Date | null;
}
interface Form {
  id: number;
  title?: string | null;
  status: string;
  appointmentId?: number | null;
}

export function ClientCardBody({
  clientId,
  listed,
  summary,
  rowOf,
  calendarReady = true,
  onName,
}: Omit<ClientCardProps, "open" | "trapBack" | "onClose" | "name"> & {
  clientId: string;
  /** Their name, once their own record has it. */
  onName?: (name: string) => void;
}) {
  const query = trpc.projects.clientWorkspace.useQuery(
    { clientId },
    { retry: (count, error) => !isForbidden(error) && count < 2 }
  );
  // the AI summary for the At a glance strip, read on its own so the card never waits for it; not
  // asked for when the client list already says their details are held back
  const summaryWanted = listed?.profileAvailable !== false;
  const summaryQuery = trpc.projects.clientConversationSummary.useQuery(
    { clientId },
    {
      enabled: summaryWanted,
      retry: false,
      staleTime: 60_000,
      refetchOnWindowFocus: false,
    }
  );
  const saved = useArtistZone();
  const conversationSummary =
    (summaryQuery.data as ConversationSummary | null | undefined) ?? null;
  const data = query.data as
    | {
        client?: {
          name?: string | null;
          email?: string | null;
          phone?: string | null;
          avatar?: string | null;
        } | null;
        profileAvailable?: boolean;
        conversationId?: number | null;
        sessions: Session[];
        notes: Note[];
        forms: Form[];
        /** The artist's own tags on them. Absent from an older server. */
        tags?: string[];
        /** An email typed when they were added that their record could not carry. */
        keptEmail?: string | null;
        /** The At a glance facts. Absent from an older server, null when not read. */
        glance?: ClientGlance | null;
      }
    | undefined;
  const ownName = data?.client?.name?.trim() || "";
  useEffect(() => {
    if (ownName) onName?.(ownName);
    // onName is a fresh function each render; only the name matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownName]);
  const name = ownName || listed?.name || summary?.name || "Client";

  if (isForbidden(query.error))
    return (
      <Card className="tf-ppl-notice" role="status">
        <p className="tf-h">Not one of your clients yet</p>
        <p className="tf-sub">
          {name === "Client" ? "This person" : name} isn’t one of your clients
          yet, so there is nothing to show here. They appear in your people once
          they send you a request or a message.
        </p>
      </Card>
    );
  if (!data) {
    if (query.error)
      return (
        <Card className="tf-ppl-notice" role="alert">
          <p className="tf-h">Their card could not be loaded</p>
          <p className="tf-sub">Check the connection and try again.</p>
          <Button block onClick={() => void query.refetch()}>
            Try again
          </Button>
        </Card>
      );
    return (
      <div className="tf-ppl-wait" role="status" aria-live="polite">
        <span className="tf-ppl-wait-orb" aria-hidden="true" />
        <span className="tf-sr">Loading their card</span>
      </div>
    );
  }

  // either answer may hold the details back: the client list, or the workspace itself
  const limited =
    listed?.profileAvailable === false || data.profileAvailable === false;
  const project = summary?.project ?? null;
  const spent = data.sessions.reduce((sum, s) => sum + (s.paidCents || 0), 0);
  const conversationId = data.conversationId ?? null;
  const email = limited ? null : data.client?.email || data.keptEmail || null;
  const phone = limited ? null : data.client?.phone;
  const now = Date.now();
  // every time on the card on the artist's clock, as the At a glance strip says it, never the device's
  const artistZone = data.glance?.timeZone || saved.zone;
  const dayTime = (at: number) => whenLabel(at, artistZone, now);
  // the calendar is not read yet, or failed, or does not reach their date: their own record still
  // has their sittings
  const ahead =
    !calendarReady || !summary || summary.bookedBeyond
      ? nextOf(data.sessions, now)
      : null;
  const headLine = project
    ? projectText(project)
    : ahead
      ? ahead.projectName || ahead.title || "A sitting is booked"
      : summary?.unconfirmed
        ? "A date is waiting to be confirmed"
        : (
              summary
                ? summary.comingUp || summary.bookedBeyond
                : !calendarReady &&
                  !!(listed?.hasUpcoming || listed?.hasPendingBooking)
            )
          ? "Has a sitting coming up"
          : (summary?.quoteSent ?? listed?.quoteSent)
            ? "Quote sent, not accepted yet"
            : (summary?.onWaitlist ?? listed?.onWaitlist)
              ? "On the waitlist"
              : "Nothing booked yet";

  return (
    <div className="tf-ppl-card">
      <div className="tf-ppl-card-head">
        <AvatarOrb
          name={name}
          src={data.client?.avatar ?? summary?.avatar}
          size={84}
          ring={{
            value: project?.progress ?? 0,
            label: project ? projectText(project) : undefined,
          }}
        />
        <div className="tf-grow">
          <p className="tf-ppl-card-line">{headLine}</p>
          {limited ? (
            <p className="tf-cap">{CLIENT_DETAILS_PENDING}</p>
          ) : email || phone ? (
            <p className="tf-cap tf-ppl-contact">
              {email ? <a href={`mailto:${email}`}>{email}</a> : null}
              {email && phone ? <span aria-hidden="true">, </span> : null}
              {phone ? <a href={`tel:${phone}`}>{phone}</a> : null}
            </p>
          ) : (
            <p className="tf-cap">No email or phone number on their record.</p>
          )}
        </div>
      </div>

      <GlanceStrip
        glance={data.glance}
        name={name}
        timeZone={artistZone}
        now={now}
        shownNextId={summary?.next?.id ?? ahead?.id ?? null}
        summary={limited ? null : conversationSummary}
        summaryLoading={!limited && summaryWanted && summaryQuery.isLoading}
      />

      <Card className="tf-ppl-facts">
        <div className="tf-grow">
          <p className="tf-figure tf-figure--sm">
            <Money cents={spent} short format={formatAud} />
          </p>
          <p className="tf-cap">
            {spent
              ? "paid by them towards their sittings, before fees"
              : "nothing paid yet"}
          </p>
        </div>
        {project && project.total > 1 ? (
          <Ring
            value={project.progress}
            size={76}
            label={`${project.done} of ${project.total}`}
            sub="sittings"
            title={project.name}
            ariaLabel={`${project.name}: ${project.done} of ${project.total} sittings done`}
          />
        ) : null}
      </Card>

      <NextRow
        summary={summary}
        ahead={ahead}
        now={now}
        zone={artistZone}
        dayTime={dayTime}
        rowOf={rowOf}
        conversationId={conversationId}
      />

      {Array.isArray(data.tags) ? (
        <Tags
          clientId={clientId}
          limited={limited}
          tags={data.tags}
          query={query}
        />
      ) : null}

      <Notes
        clientId={clientId}
        limited={limited}
        query={query}
        notes={data.notes}
        zone={artistZone}
      />

      <Disclosure
        title="Sittings"
        trail={data.sessions.length ? String(data.sessions.length) : "None yet"}
      >
        {data.sessions.length ? (
          <div className="tf-ppl-list">
            {data.sessions.map(s => (
              <Row
                key={s.id}
                title={s.projectName || s.title || "Sitting"}
                sub={`${dayTime(instant(s.startTime).getTime())} · ${statusLabel(s.status)} · ${formatAudShort(s.paidCents || 0)} paid`}
                chevron
                onClick={() =>
                  openSitting({
                    appointmentId: s.id,
                    conversationId: s.conversationId ?? conversationId,
                    startsAt: instant(s.startTime).getTime(),
                    row: rowOf?.(s.id) ?? null,
                  })
                }
              />
            ))}
          </div>
        ) : (
          <p className="tf-sub">No sittings yet. Book in sends them a quote.</p>
        )}
      </Disclosure>

      <Disclosure
        title="Forms"
        trail={data.forms.length ? String(data.forms.length) : "None yet"}
      >
        {data.forms.length ? (
          <div className="tf-ppl-list">
            {data.forms.map(f => (
              <Row
                key={f.id}
                lead={
                  <span className="tf-ppl-form-icon" aria-hidden="true">
                    <Icon
                      name={f.status === "signed" ? "check" : "sign"}
                      size={18}
                    />
                  </span>
                }
                title={f.title || "Form"}
                sub={formLabel(f.status)}
                chevron={!!f.appointmentId && !!conversationId}
                href={
                  f.appointmentId && conversationId
                    ? `/projects/${conversationId}?session=${f.appointmentId}`
                    : undefined
                }
              />
            ))}
          </div>
        ) : (
          <p className="tf-sub">
            No forms yet. Consent forms you send for a sitting show here.
          </p>
        )}
      </Disclosure>

      {conversationId ? null : (
        <p className="tf-cap" role="status">
          There is no conversation with them yet, so there is nothing to message
          into. Book in starts one when the quote is sent.
        </p>
      )}
      <SheetFoot className="tf-ppl-foot">
        <Button
          big
          icon="message"
          href={conversationId ? `/chat/${conversationId}` : undefined}
          disabled={!conversationId}
        >
          Message
        </Button>
        <Button
          big
          kind="primary"
          icon="calendar"
          // the Quote sheet opens over the card, so closing it comes back here
          onClick={() =>
            openQuote(conversationId ? { conversationId } : { clientId })
          }
        >
          Book in
        </Button>
      </SheetFoot>
    </div>
  );
}

/* ---------------------------------------------------------------- next sitting, or why there is none */
/** Their next sitting from their own record: not cancelled, not done and not yet started. */
function nextOf(sessions: Session[], now: number): Session | null {
  return (
    sessions
      .filter(
        s =>
          !["cancelled", "no-show", "completed"].includes(s.status) &&
          instant(s.startTime).getTime() > now
      )
      .sort((a, b) => +instant(a.startTime) - +instant(b.startTime))[0] ?? null
  );
}

/** What is still to pay, the same way the Sitting sheet says it; nothing when no price is set. */
export function moneyLine(s: {
  paidCents: number;
  remainingCents: number;
}): string | null {
  if (s.remainingCents > 0)
    return `${formatAudShort(s.remainingCents)} still to pay`;
  if (s.paidCents > 0) return "Paid in full";
  return null;
}

function NextRow({
  summary,
  ahead,
  now,
  zone,
  dayTime,
  rowOf,
  conversationId,
}: {
  summary?: PersonSummary | null;
  /** The next sitting from their own record, when the calendar cannot say. */
  ahead: Session | null;
  now: number;
  zone: string;
  /** A date and time in words, on the artist's clock. */
  dayTime: (at: number) => string;
  rowOf?: (id: number) => Row | null;
  conversationId: number | null;
}) {
  const next = summary?.next ?? null;
  if (next) {
    const bits = [
      next.service +
        (next.total > 1 ? `, sitting ${next.index} of ${next.total}` : ""),
      moneyLine(next),
    ].filter(Boolean);
    return (
      <Card
        tight
        className="tf-ppl-next"
        onClick={() =>
          openSitting({
            appointmentId: next.id,
            conversationId: next.conversationId ?? conversationId,
            startsAt: next.start,
            row: rowOf?.(next.id) ?? null,
          })
        }
      >
        <NextIcon />
        <span className="tf-grow">
          <span className="tf-cap tf-ppl-line">Next sitting</span>
          <span className="tf-ppl-next-when">{dayTime(next.start)}</span>
          <span className="tf-sub tf-ppl-line">{bits.join(". ")}</span>
        </span>
        <span className="tf-ppl-next-chev" aria-hidden="true">
          <Icon name="forward" size={18} />
        </span>
      </Card>
    );
  }
  // the calendar is not read yet or failed: their own record still knows the next date
  if (ahead) {
    const at = instant(ahead.startTime).getTime();
    return (
      <Card
        tight
        className="tf-ppl-next"
        onClick={() =>
          openSitting({
            appointmentId: ahead.id,
            conversationId: ahead.conversationId ?? conversationId,
            startsAt: at,
          })
        }
      >
        <NextIcon />
        <span className="tf-grow">
          <span className="tf-cap tf-ppl-line">Next sitting</span>
          <span className="tf-ppl-next-when">{dayTime(at)}</span>
          <span className="tf-sub tf-ppl-line">
            {ahead.projectName || ahead.title || "Sitting"}.{" "}
            {statusLabel(ahead.status)}
          </span>
        </span>
        <span className="tf-ppl-next-chev" aria-hidden="true">
          <Icon name="forward" size={18} />
        </span>
      </Card>
    );
  }
  let title: ReactNode = "Nothing booked";
  let sub = "Book in sends them a quote with a date already picked.";
  if (summary?.comingUp) {
    title = "Has a sitting coming up";
    sub = "Your calendar did not load, so its date is not shown here.";
  } else if (summary?.bookedBeyond) {
    title = "Has a sitting coming up";
    sub = "It is further out than your calendar shows.";
  } else if (summary?.unconfirmed) {
    title = <StatusLine tone="waiting">Not confirmed yet</StatusLine>;
    sub = "They have a date waiting to be confirmed. It shows here once it is.";
  } else if (summary?.quoteSent) {
    title = <StatusLine tone="waiting">Quote sent</StatusLine>;
    sub = "Waiting for them to accept it. The date is theirs once they do.";
  } else if (summary?.project?.unfinished) {
    const p = summary.project;
    title = <StatusLine tone="attention">Due back</StatusLine>;
    sub = `${p.name} is unfinished, ${p.done} of ${p.total} sittings done and no date set.`;
  } else if (summary?.onWaitlist) {
    title = <StatusLine tone="waiting">On the waitlist</StatusLine>;
    sub = "They are waiting for an earlier time to open up.";
  } else if (summary?.last) {
    sub = `Last sitting ${fmtDay(summary.last.start, now, zone) === "Yesterday" ? "yesterday" : fmtDate(summary.last.start, zone)}, ${summary.last.service}.`;
  } else if (summary?.hasLead) {
    title = <StatusLine tone="waiting">Sent a request</StatusLine>;
    sub = "Book in sends them a quote.";
  }
  return (
    <Card tight className="tf-ppl-next tf-ppl-next--plain">
      <NextIcon />
      <span className="tf-grow">
        <span className="tf-ppl-next-when">{title}</span>
        <span className="tf-sub tf-ppl-line">{sub}</span>
      </span>
    </Card>
  );
}

const NextIcon = () => (
  <span className="tf-ppl-next-icon" aria-hidden="true">
    <Icon name="calendar" size={20} />
  </span>
);

/* ---------------------------------------------------------------- tags */
/**
 * The artist's private tags: the suggestions and their own, each a chip that turns on and off. A tag
 * the artist typed is gone once it is off, so taking one off offers Undo.
 */
function Tags({
  clientId,
  limited,
  tags,
  query,
}: {
  clientId: string;
  limited: boolean;
  tags: string[];
  query: { refetch: () => unknown };
}) {
  const [shown, setShown] = useState<string[]>(tags);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const addChip = useRef<HTMLDivElement>(null);
  const inputBox = useRef<HTMLDivElement>(null);
  const set = trpc.clientProfile.setClientTag.useMutation();
  const utils = trpc.useUtils();
  // a fresh read of their card wins, unless a change is still on its way
  useEffect(() => {
    if (busy.size === 0) setShown(tags);
    // only a new answer from the server resets the chips
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tags]);
  useEffect(() => {
    if (adding) inputBox.current?.querySelector("input")?.focus();
  }, [adding]);

  const toggle = async (tag: string, on: boolean): Promise<boolean> => {
    const before = shown;
    setShown(on ? [...before, tag] : before.filter(t => !sameTag(t, tag)));
    setBusy(prev => new Set(prev).add(tag));
    try {
      const result = await set.mutateAsync({ clientId, tag, on });
      setShown(result.tags);
      void utils.conversations.getClients.invalidate();
      void query.refetch();
      return true;
    } catch (error) {
      setShown(before);
      toast(readableError(error), { tone: "attention" });
      return false;
    } finally {
      setBusy(prev => {
        const next = new Set(prev);
        next.delete(tag);
        return next;
      });
    }
  };

  const closeAdd = () => {
    setAdding(false);
    setTyped("");
    setProblem(null);
    setTimeout(() => addChip.current?.querySelector("button")?.focus(), 30);
  };
  const saveTyped = async () => {
    const tag = cleanTag(typed);
    if (!tag) {
      setProblem("Type a tag first.");
      return;
    }
    // the same tag in another case is the one that exists
    const had = tagChoices(shown).find(c => sameTag(c.tag, tag));
    if (had?.on) {
      toast(`“${had.tag}” is already on`);
      closeAdd();
      return;
    }
    if (await toggle(had?.tag ?? tag, true)) closeAdd();
  };

  const choices = tagChoices(shown);
  return (
    <section className="tf-ppl-notes" aria-label="Tags">
      <div className="tf-ppl-sechead">
        <h3 className="tf-over">Tags</h3>
        <span className="tf-cap">Only you see these</span>
      </div>
      {limited ? (
        <>
          <p className="tf-sub">
            Tags open up once they reply to you, book or pay.
          </p>
          {shown.length ? (
            <div className="tf-wrap" role="group" aria-label="Their tags">
              {shown.map(tag => (
                <Chip key={tag} on>
                  {tag}
                </Chip>
              ))}
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className="tf-wrap" role="group" aria-label="Tag choices">
            {choices.map(c => (
              <Chip
                key={c.tag}
                on={c.on}
                disabled={busy.has(c.tag)}
                onClick={async () => {
                  const ok = await toggle(c.tag, !c.on);
                  if (ok && c.own && c.on)
                    undoPill("Tag removed", () => void toggle(c.tag, true), {
                      undone: "Tag is back",
                    });
                }}
              >
                {c.tag}
              </Chip>
            ))}
            {adding ? null : (
              <div ref={addChip}>
                <Chip icon="plus" onClick={() => setAdding(true)}>
                  Your own
                </Chip>
              </div>
            )}
          </div>
          {adding ? (
            <div
              ref={inputBox}
              className="tf-ppl-inline"
              onKeyDown={e => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  closeAdd();
                }
              }}
            >
              <TextField
                label="Your own tag"
                hideLabel
                placeholder="For example, Left-handed"
                value={typed}
                maxLength={TAG_MAX}
                enterKeyHint="done"
                onChange={v => {
                  setTyped(v);
                  if (problem) setProblem(null);
                }}
                onEnter={() => void saveTyped()}
                tone={problem ? "bad" : undefined}
                hint={problem ?? undefined}
              />
              <Button
                aria-label="Add tag"
                disabled={!typed.trim() || set.isPending}
                onClick={() => void saveTyped()}
              >
                Add
              </Button>
              <button
                type="button"
                className="tf-iconbtn"
                aria-label="Close without adding a tag"
                onClick={closeAdd}
              >
                <Icon name="close" size={18} />
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- notes */
const isNotFound = (error: unknown) =>
  (error as { data?: { code?: string } } | null)?.data?.code === "NOT_FOUND";

function Notes({
  clientId,
  limited,
  query,
  notes,
  zone,
}: {
  clientId: string;
  limited: boolean;
  query: { refetch: () => unknown };
  notes: Note[];
  zone: string;
}) {
  const [draft, setDraftState] = useState(() => drafts.get(clientId) ?? "");
  const setDraft = (value: string) => {
    setDraftState(value);
    if (value) drafts.set(clientId, value);
    else drafts.delete(clientId);
  };
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const tick = useSavedTick();
  const add = trpc.clientProfile.addClientNote.useMutation({
    onSuccess: (_data, sent) => {
      // a draft changed while the save was on its way is kept
      if ((drafts.get(sent.clientId) ?? "").trim() === sent.note)
        drafts.delete(sent.clientId);
      setDraftState(prev => (prev.trim() === sent.note ? "" : prev));
      tick.show();
      void query.refetch();
    },
  });
  const remove = trpc.clientProfile.deleteClientNote.useMutation();
  // the Undo window is the confirmation: nothing is sent until it ends
  const removing = useConfirmed<{ id: string }>({
    run: async ({ id }) => {
      try {
        return await remove.mutateAsync({ noteId: id });
      } catch (error) {
        // already gone (removed on another device): the list catches up without a word
        if (isNotFound(error)) return { success: true };
        throw error;
      }
    },
    optimistic: ({ id }) => {
      setHidden(prev => new Set(prev).add(id));
      return () =>
        setHidden(prev => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
    },
    text: "Removing the note",
    doneText: "Note removed",
    undoneText: "Note kept",
    onDone: () => void query.refetch(),
  });
  // the server may refuse a save for someone the list has not caught up on
  const pending = limited || isForbidden(add.error);
  const save = () => {
    const note = draft.trim();
    if (note && !add.isPending) add.mutate({ clientId, note });
  };
  const shown = notes.filter(n => !hidden.has(String(n.id)));
  const now = Date.now();
  return (
    <section className="tf-ppl-notes" aria-label="Notes">
      <div className="tf-ppl-sechead">
        <h3 className="tf-over">Notes</h3>
        <span className="tf-cap">Only you see these</span>
        <SavedTick on={tick.on} words="Note saved" className="tf-ppl-saved" />
      </div>
      {pending ? (
        <p className="tf-sub">
          {shown.length
            ? "New notes open up once they reply to you, book or pay. Earlier notes stay below."
            : CLIENT_NOTES_PENDING}
        </p>
      ) : (
        <div className="tf-ppl-inline">
          <TextField
            label="Add a note"
            hideLabel
            placeholder="Add a note"
            value={draft}
            maxLength={500}
            enterKeyHint="done"
            disabled={add.isPending}
            onChange={setDraft}
            onEnter={save}
            tone={add.error ? "bad" : undefined}
            hint={
              add.error
                ? `${readableError(add.error)}. Your note is still here.`
                : undefined
            }
          />
          <Button
            aria-label="Add note"
            disabled={!draft.trim() || add.isPending}
            onClick={save}
          >
            {add.isPending ? "Saving" : "Add"}
          </Button>
        </div>
      )}
      {shown.length ? (
        <ul className="tf-ppl-note-list">
          {shown.map(n => (
            <li key={n.id} className="tf-ppl-note">
              <div className="tf-grow">
                <p className="tf-ppl-note-text">{n.note}</p>
                {n.createdAt ? (
                  <p className="tf-cap">
                    {fmtDay(instant(n.createdAt).getTime(), now, zone)}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                className="tf-iconbtn tf-ppl-note-x"
                aria-label="Remove this note"
                onClick={() => removing.confirm({ id: String(n.id) })}
              >
                <Icon name="trash" size={18} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- a calm section that opens */
function Disclosure({
  title,
  trail,
  children,
}: {
  title: string;
  trail?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className="tf-ppl-more">
      <h3 className="tf-ppl-more-h">
        <button
          type="button"
          className="tf-ppl-more-btn"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(o => !o)}
        >
          <span className="tf-over">{title}</span>
          <span className="tf-cap">{trail}</span>
          <Icon
            name="down"
            size={18}
            className={open ? "tf-ppl-chev is-open" : "tf-ppl-chev"}
          />
        </button>
      </h3>
      <div id={id} hidden={!open} className="tf-ppl-more-body">
        {children}
      </div>
    </section>
  );
}
