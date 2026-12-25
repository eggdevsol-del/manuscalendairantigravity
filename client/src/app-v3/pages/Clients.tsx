import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useRouter, useSearch } from "wouter";
import { useBrowserLocation } from "wouter/use-browser-location";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { useNow } from "../design/LockParts";
import {
  AvatarOrb,
  Button,
  Card,
  Figure,
  FlowScreen,
  Icon,
  IconButton,
  SectionLabel,
  TopBar,
} from "../flow";
import { NavContext } from "../flow/navContext";
import { readCalendar } from "../flow/home/homeData";
import { useArtistZone } from "../flow/home/useArtistZone";
import { dayStart } from "../flow/home/zoneTime";
import {
  AddPersonSheet,
  ClientCard,
  GROUPS,
  bookedCaption,
  calendarRange,
  orbLabel,
  orbLines,
  peopleFound,
  readPeople,
  searchPeople,
  useAddPerson,
  type GroupKey,
  type PersonInput,
  type PersonSummary,
} from "../flow/people";

/* The client list has no added date, so someone just added is kept first by id while People is left
   and come back to (the practice walkthrough remounts it on every change). It lapses once they move
   to another row, or after half an hour. */
const ADDED_MS = 30 * 60000;
let lastAdded: { id: string; at: number } | null = null;
const keptAdded = () =>
  lastAdded && Date.now() - lastAdded.at < ADDED_MS ? lastAdded.id : null;
const rowScroll = new Map<string, number>();
/** Forget who was just added and where each row was scrolled to (tests). */
export function resetPeople() {
  lastAdded = null;
  rowScroll.clear();
}

/**
 * The Add sheet hands its history entry back as it closes. The card opens after that has happened,
 * so its own entry does not land on top of a stale one that would make Back seem to do nothing.
 */
function afterSheetEntry(then: () => void) {
  const depth = () =>
    typeof window === "undefined" ? 0 : (window.history.state?.tfSheet ?? 0);
  const from = depth();
  if (!from) {
    then();
    return;
  }
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    window.removeEventListener("popstate", onPop);
    clearInterval(check);
    clearTimeout(late);
    then();
  };
  const onPop = () => {
    if (depth() < from) run();
  };
  window.addEventListener("popstate", onPop);
  // a slow device may take a while to close the sheet; the entry may also go some other way
  const check = setInterval(onPop, 100);
  const late = setTimeout(run, 3000);
}

type Listed = PersonInput & { name?: string | null; email?: string | null };

/** People: one figure, a name search, and clients as orbs in calm rows. A client's card opens as a sheet. */
export default function Clients() {
  const [path, go] = useLocation();
  const search = useSearch();
  const selected = new URLSearchParams(search).get("client");
  const nav = useContext(NavContext);
  const browser = useRouter().hook === useBrowserLocation;
  const { user } = useAuth();
  const now = useNow();
  // every day and time here is on the artist's saved clock, so nothing dated shows until it is known
  const { zone, ready: zoneReady } = useArtistZone();
  const today0 = dayStart(now, zone);
  const range = useMemo(() => calendarRange(today0), [today0]);

  const clients = trpc.conversations.getClients.useQuery();
  const calendar = trpc.appointments.getArtistCalendar.useQuery(
    { artistId: user?.id ?? "", startDate: range.start, endDate: range.end },
    { enabled: !!user?.id && zoneReady }
  );
  const listed = useMemo(
    () =>
      ((clients.data ?? []) as (Listed | null)[]).filter(
        (c): c is Listed => !!c?.id
      ),
    [clients.data]
  );
  const rows = useMemo(
    () => ((calendar.data ?? []) as Record<string, any>[]).filter(Boolean),
    [calendar.data]
  );
  const sittings = useMemo(() => readCalendar(rows).sittings, [rows]);
  const rowById = useMemo(
    () => new Map(rows.map(r => [r.id as number, r])),
    [rows]
  );
  const [justAdded, setJustAdded] = useState<string | null>(keptAdded);
  const calendarReady = zoneReady && calendar.data !== undefined;
  const calendarLoading = !!user?.id && !calendarReady && !calendar.error;
  const people = useMemo(
    () =>
      readPeople(
        listed,
        calendarReady ? sittings : [],
        now,
        zone,
        justAdded,
        calendarReady
      ),
    [listed, sittings, now, zone, justAdded, calendarReady]
  );
  // once they are booked, or due back, they are no longer new
  const addedRow = justAdded ? people.groupOf.get(justAdded) : undefined;
  useEffect(() => {
    if (!calendarReady || !addedRow || addedRow === "other") return;
    if (lastAdded?.id === justAdded) lastAdded = null;
    setJustAdded(null);
  }, [addedRow, calendarReady, justAdded]);

  const [q, setQ] = useState("");
  const found = useMemo(() => searchPeople(people, q), [people, q]);
  const qRef = useRef<HTMLInputElement>(null);
  const clearSearch = () => {
    setQ("");
    qRef.current?.focus({ preventScroll: true });
  };

  // the card stays drawn while it falls closed
  const [shownId, setShownId] = useState<string | null>(selected);
  useEffect(() => {
    if (selected) setShownId(selected);
  }, [selected]);
  const openCard = useCallback(
    (id: string) => go(`${path}?client=${encodeURIComponent(id)}`),
    [go, path]
  );
  const closeCard = useCallback(() => {
    if (!selected) return;
    // opened from this page: step back to it. Arrived by a link: stay here without the card
    if (!nav?.cameFrom(path) || !nav.step()) go(path, { replace: true });
  }, [go, nav, path, selected]);

  const [adding, setAdding] = useState<string | null>(null);
  const roster = useMemo(
    () => listed.map(c => ({ id: c.id, name: c.name || "" })),
    [listed]
  );
  const [addedName, setAddedName] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const onAdded = useCallback(
    (clientId: string, existing: boolean, name: string) => {
      setAddedName({ id: clientId, name });
      setAdding(null);
      setQ("");
      if (!existing) {
        lastAdded = { id: clientId, at: Date.now() };
        setJustAdded(clientId);
      }
      void clients.refetch();
      afterSheetEntry(() => openCard(clientId));
    },
    [clients, openCard]
  );
  const quickAdd = useAddPerson(roster, onAdded);
  const [quickProblem, setQuickProblem] = useState<string | null>(null);

  const typed = q.trim().replace(/\s+/g, " ");
  const loading = (clients.isLoading && !clients.data) || calendarLoading;
  const cardListed = shownId
    ? (listed.find(c => c.id === shownId) ?? null)
    : null;

  return (
    <FlowScreen name="people" tourTitle="Client records">
      <TopBar
        title="People"
        back
        align="left"
        right={
          <IconButton
            icon="plus"
            label="Add someone"
            glass
            onClick={() => setAdding("")}
          />
        }
      />
      <Figure
        as="p"
        caption={
          calendarReady
            ? bookedCaption(people.bookedCount)
            : "clients booked in the next 8 weeks"
        }
      >
        {calendarReady ? String(people.bookedCount) : "–"}
      </Figure>

      <div className={q ? "tf-ppl-search has-text" : "tf-ppl-search"}>
        <span className="tf-ppl-search-icon" aria-hidden="true">
          <Icon name="search" size={20} />
        </span>
        <label className="tf-sr" htmlFor="people-search">
          Search clients
        </label>
        <input
          id="people-search"
          ref={qRef}
          className="tf-input"
          type="search"
          autoComplete="off"
          enterKeyHint="search"
          placeholder="Search people"
          value={q}
          onChange={e => {
            setQ(e.target.value);
            setQuickProblem(null);
          }}
          onKeyDown={e => {
            if (e.key === "Escape" && q) {
              e.preventDefault();
              e.stopPropagation();
              clearSearch();
            }
          }}
        />
        {q ? (
          <IconButton
            icon="close"
            label="Clear search"
            size={18}
            onClick={clearSearch}
          />
        ) : null}
      </div>

      <div className="tf-ppl-list-wrap" aria-busy={loading}>
        {clients.error && !clients.data ? (
          <Card className="tf-ppl-notice" role="alert">
            <p className="tf-h">Your people could not be loaded</p>
            <p className="tf-sub">Check the connection and try again.</p>
            <Button block onClick={() => void clients.refetch()}>
              Try again
            </Button>
          </Card>
        ) : loading && !typed ? (
          <div className="tf-ppl-row" role="status">
            <span className="tf-sr">Loading your people</span>
            {[0, 1, 2, 3].map(i => (
              <span
                key={i}
                className="tf-ppl-orb tf-ppl-orb--ghost"
                aria-hidden="true"
              >
                <span className="tf-ppl-wait-orb" />
              </span>
            ))}
          </div>
        ) : typed ? (
          found.length ? (
            <section className="tf-ppl-group" aria-label="Search results">
              <SectionLabel>{peopleFound(found.length)}</SectionLabel>
              <div className="tf-ppl-grid">
                {found.map(f => (
                  <PersonOrb
                    key={f.person.id}
                    person={f.person}
                    group={f.group}
                    now={now}
                    zone={zone}
                    onOpen={openCard}
                  />
                ))}
              </div>
            </section>
          ) : (
            <Card className="tf-ppl-none">
              <p className="tf-h">No one called “{typed}”</p>
              <p className="tf-sub">
                Add them with just a name and book them in from their card.
              </p>
              {quickProblem ? (
                <p className="tf-hint tf-hint--bad" role="alert">
                  {quickProblem}
                </p>
              ) : null}
              <Button
                kind="primary"
                icon="plus"
                disabled={quickAdd.busy}
                onClick={async () => {
                  const failed = await quickAdd.add({ name: typed });
                  setQuickProblem(failed);
                }}
              >
                {quickAdd.busy ? "Adding" : `Add ${typed.split(" ")[0]}`}
              </Button>
            </Card>
          )
        ) : listed.length ? (
          <>
            {GROUPS.map(G => {
              const list = people.groups[G.key];
              if (!list.length) return null;
              // with no calendar no one can be put in a booked row: they are simply your people
              const title =
                calendar.error && G.key === "other" ? "Your people" : G.title;
              return (
                <section
                  key={G.key}
                  className="tf-ppl-group"
                  aria-label={title}
                >
                  <SectionLabel trail={G.note ?? String(list.length)}>
                    {title}
                  </SectionLabel>
                  <Row
                    keepKey={G.key}
                    toStart={!!justAdded && list[0]?.id === justAdded}
                  >
                    {list.map(p => (
                      <PersonOrb
                        key={p.id}
                        person={p}
                        group={G.key}
                        now={now}
                        zone={zone}
                        onOpen={openCard}
                      />
                    ))}
                  </Row>
                </section>
              );
            })}
            {calendar.error ? (
              <p className="tf-sub tf-ppl-trouble" role="status">
                Your calendar did not load, so sittings are not shown here.{" "}
                <button
                  type="button"
                  className="tf-ppl-link"
                  onClick={() => void calendar.refetch()}
                >
                  Try again
                </button>
              </p>
            ) : null}
          </>
        ) : (
          <Card className="tf-ppl-none">
            <p className="tf-h">No one here yet</p>
            <p className="tf-sub">
              People appear here when they send you a request. You can also add
              someone you already tattoo.
            </p>
            <Button kind="primary" icon="plus" onClick={() => setAdding("")}>
              Add someone
            </Button>
          </Card>
        )}
      </div>

      <AddPersonSheet
        open={adding !== null}
        initialName={adding ?? ""}
        onClose={() => setAdding(null)}
        people={roster}
        onAdded={onAdded}
      />
      <ClientCard
        clientId={shownId}
        open={!!selected}
        onClose={closeCard}
        listed={cardListed}
        summary={shownId ? people.byId.get(shownId) : null}
        rowOf={id => rowById.get(id) ?? null}
        calendarReady={calendarReady}
        name={addedName?.id === shownId ? addedName.name : null}
        trapBack={!browser}
      />
    </FlowScreen>
  );
}

/** One person: their orb, its ring how far their project has come, and when they are next in. */
function PersonOrb({
  person,
  group,
  now,
  zone,
  onOpen,
}: {
  person: PersonSummary;
  group: GroupKey;
  now: number;
  zone: string;
  onOpen: (id: string) => void;
}) {
  return (
    <button
      type="button"
      className="tf-ppl-orb"
      aria-label={orbLabel(person, group, now, zone)}
      onClick={() => onOpen(person.id)}
    >
      <AvatarOrb
        name={person.name}
        src={person.avatar}
        size={78}
        ring={{ value: person.project?.progress ?? 0 }}
      />
      <span className="tf-ppl-orb-name">{person.first}</span>
      <span className="tf-ppl-orb-sub">
        {orbLines(person, group, now, zone).map(line => (
          <span key={line}>{line}</span>
        ))}
      </span>
    </button>
  );
}

/** A row that scrolls sideways and keeps its place when People is come back to. */
function Row({
  keepKey,
  toStart,
  children,
}: {
  keepKey: string;
  toStart: boolean;
  children: ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    node.scrollLeft = toStart ? 0 : (rowScroll.get(keepKey) ?? 0);
    const save = () => rowScroll.set(keepKey, node.scrollLeft);
    node.addEventListener("scroll", save, { passive: true });
    return () => node.removeEventListener("scroll", save);
  }, [keepKey, toStart]);
  return (
    <div ref={el} className="tf-hscroll tf-ppl-row">
      {children}
    </div>
  );
}
