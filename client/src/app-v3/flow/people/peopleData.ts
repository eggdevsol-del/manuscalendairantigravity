/* Pure rules for People: who is in which row, their next and last sitting, how far a project has come
   and why someone is due back. Worked out from the client list and the artist's calendar, the rows the
   server already sends, so it can be tested without the API. Days and times are on the artist's saved
   zone (useArtistZone), which every reader here asks for: a sitting's own zone may be an older one. */
import type { HomeSitting } from "../home/homeData";
import {
  dayDiff,
  fmtDate,
  fmtDay,
  fmtDayTime,
  fmtTime,
} from "../home/zoneTime";

const DAY = 24 * 3600000;

/** A finished sitting this long ago, with nothing booked since, suggests the client is due back. */
export const DUE_BACK_DAYS = 83;
/** "Booked in the next 8 weeks". */
export const BOOKED_DAYS = 56;

/** One person of conversations.getClients, as far as People reads it. */
export interface PersonInput {
  id: string;
  name?: string | null;
  avatar?: string | null;
  /** A confirmed sitting ahead, as the calendar shows them. */
  hasUpcoming?: boolean | null;
  /** A sitting ahead that is not confirmed yet (its deposit is not paid). */
  hasPendingBooking?: boolean | null;
  hasLead?: boolean | null;
  profileAvailable?: boolean | null;
  /** When they first wrote to the artist, ISO. */
  addedAt?: string | null;
  /** Their latest project, counted over every sitting the server has, not only the calendar's. */
  project?: {
    sessionPlanId?: number | null;
    name?: string | null;
    done: number;
    total: number;
  } | null;
  /** A quote is out and not answered yet. */
  quoteSent?: boolean | null;
  /** Waiting for an earlier time, or offered one. */
  onWaitlist?: boolean | null;
  /** The artist's own tags on them (only the artist sees these). */
  tags?: string[] | null;
}

export interface Project {
  name: string;
  done: number;
  total: number;
  /** done of total, 0 to 1. */
  progress: number;
  /** Sittings left to do and none booked. */
  unfinished: boolean;
}

export interface PersonSummary {
  id: string;
  name: string;
  first: string;
  avatar: string | null;
  /** Their next confirmed sitting that has not ended. */
  next: HomeSitting | null;
  /** Their most recent finished sitting. */
  last: HomeSitting | null;
  project: Project | null;
  /** The server counts an upcoming sitting the calendar does not show: one that is not confirmed yet. */
  unconfirmed: boolean;
  /** The calendar could not be read, but the client list says a sitting is coming up. */
  comingUp: boolean;
  /**
   * The calendar was read and shows no sitting for them, but the client list counts a confirmed one:
   * it is further out than the calendar reaches.
   */
  bookedBeyond: boolean;
  hasLead: boolean;
  /** A quote is out and not answered yet. */
  quoteSent: boolean;
  onWaitlist: boolean;
  /** When they first wrote to the artist, in ms; null when not known. */
  addedAt: number | null;
  /** The artist's own tags on them. */
  tags: string[];
  /** Why they are due back, when they are. */
  reason: string | null;
}

export type GroupKey = "thisWeek" | "thisMonth" | "later" | "dueBack" | "other";

export const GROUPS: { key: GroupKey; title: string; note?: string }[] = [
  { key: "thisWeek", title: "This week" },
  { key: "thisMonth", title: "This month" },
  { key: "later", title: "Later" },
  { key: "dueBack", title: "Due back", note: "Suggested for you" },
  { key: "other", title: "Not booked yet" },
];

export interface People {
  groups: Record<GroupKey, PersonSummary[]>;
  /** Everyone, by id. */
  byId: Map<string, PersonSummary>;
  /** Clients with a sitting in the next 8 weeks. */
  bookedCount: number;
  /** Which row each person is in. */
  groupOf: Map<string, GroupKey>;
}

const GONE = new Set(["cancelled", "no-show", "completed", "pending"]);

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** Names compared the way people type them: case and extra spaces do not matter. */
export const normName = (text?: string | null) =>
  String(text ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

function projectOf(
  ref: HomeSitting,
  mine: HomeSitting[],
  hasNext: boolean
): Project {
  const counted = mine.filter(
    s =>
      s.status === "completed" &&
      (ref.sessionPlanId == null
        ? s.id === ref.id
        : s.sessionPlanId === ref.sessionPlanId)
  ).length;
  const total = Math.max(1, ref.total);
  // the calendar may not reach back to the first sitting, so the sitting's own number is used too
  const byIndex = ref.status === "completed" ? ref.index : ref.index - 1;
  const done = Math.min(total, Math.max(counted, byIndex));
  return {
    name: ref.service,
    done,
    total,
    progress: done / total,
    unfinished: total > 1 && done < total && !hasNext,
  };
}

/** The server's count of their latest project, which sees sittings the calendar's range does not. */
function listedProject(
  listed: NonNullable<PersonInput["project"]>,
  ref: HomeSitting | null,
  hasNext: boolean
): Project | null {
  const total = Math.max(1, Math.floor(listed.total) || 0);
  const done = Math.min(total, Math.max(0, Math.floor(listed.done) || 0));
  const name =
    (ref &&
    listed.sessionPlanId != null &&
    ref.sessionPlanId === listed.sessionPlanId
      ? ref.service
      : listed.name?.trim()) ||
    ref?.service ||
    "Project";
  return {
    name,
    done,
    total,
    progress: done / total,
    unfinished: total > 1 && done < total && !hasNext,
  };
}

const timeOf = (iso?: string | null) => {
  const t = iso ? new Date(iso).getTime() : NaN;
  return Number.isFinite(t) ? t : null;
};

/** One person: their sittings in the calendar, and what the client list says. */
export function summarise(
  person: PersonInput,
  sittings: HomeSitting[],
  now: number,
  /** The artist's saved zone. */
  zone: string,
  /** The calendar has been read. Until then a sitting it does not show says nothing. */
  calendarReady = true
): PersonSummary {
  const mine = sittings.filter(s => s.clientId === person.id);
  const next =
    mine
      .filter(s => !GONE.has(s.status) && s.end > now)
      .sort((a, b) => a.start - b.start)[0] ?? null;
  const last =
    mine
      .filter(s => s.status === "completed" && s.start <= now)
      .sort((a, b) => b.start - a.start)[0] ?? null;
  const ref = next ?? last;
  // the list counts a confirmed sitting the calendar's range does not reach (a year or more out)
  const bookedBeyond = calendarReady && !next && !!person.hasUpcoming;
  const booked = !!next || bookedBeyond;
  const project = person.project
    ? listedProject(person.project, ref, booked)
    : ref
      ? projectOf(ref, mine, booked)
      : null;
  const name = (person.name || "").trim() || "Client";
  // the calendar shows confirmed sittings only; the list says when one is waiting on its deposit
  const unconfirmed = calendarReady && !booked && !!person.hasPendingBooking;
  const comingUp =
    !calendarReady && !!(person.hasUpcoming || person.hasPendingBooking);
  let reason: string | null = null;
  // a quote that is out already asks them back: suggesting it again is noise
  if (!booked && !unconfirmed && !comingUp && !person.quoteSent) {
    if (project?.unfinished)
      reason = `${project.name} unfinished, ${project.done} of ${project.total} done`;
    else if (last) {
      const days = dayDiff(now, last.start, zone);
      if (days >= DUE_BACK_DAYS)
        reason = `Last sitting ${Math.floor(days / 7)} weeks ago`;
    }
  }
  return {
    id: person.id,
    name,
    first: firstName(name),
    avatar: person.avatar || null,
    next,
    last,
    project,
    unconfirmed,
    comingUp,
    bookedBeyond,
    hasLead: !!person.hasLead,
    quoteSent: !!person.quoteSent,
    onWaitlist: !!person.onWaitlist,
    addedAt: timeOf(person.addedAt),
    tags: (person.tags ?? []).filter(t => typeof t === "string" && t.trim()),
    reason,
  };
}

/**
 * People in calm rows: booked this week, this month, later; then due back (a project left unfinished,
 * or a last sitting about 12 weeks ago), then everyone else, newest first. Someone just added comes
 * first in their row.
 */
export function readPeople(
  clients: (PersonInput | null | undefined)[],
  sittings: HomeSitting[],
  now: number,
  /** The artist's saved zone. */
  zone: string,
  justAdded?: string | null,
  calendarReady = true
): People {
  const groups: Record<GroupKey, PersonSummary[]> = {
    thisWeek: [],
    thisMonth: [],
    later: [],
    dueBack: [],
    other: [],
  };
  const byId = new Map<string, PersonSummary>();
  const groupOf = new Map<string, GroupKey>();
  let bookedCount = 0;
  for (const person of clients) {
    if (!person?.id || byId.has(person.id)) continue;
    const s = summarise(person, sittings, now, zone, calendarReady);
    byId.set(s.id, s);
    let key: GroupKey;
    if (s.next) {
      const n = Math.max(0, dayDiff(s.next.start, now, zone));
      if (n < BOOKED_DAYS) bookedCount++;
      key = n < 7 ? "thisWeek" : n < 31 ? "thisMonth" : "later";
    } else
      // a confirmed sitting past the calendar's year is booked, so Later, never "Not booked yet"
      key = s.bookedBeyond ? "later" : s.reason ? "dueBack" : "other";
    groups[key].push(s);
    groupOf.set(s.id, key);
  }
  // sittings past the calendar's year have no date here: they come last in Later
  for (const key of ["thisWeek", "thisMonth", "later"] as const)
    groups[key].sort(
      (a, b) => (a.next?.start ?? Infinity) - (b.next?.start ?? Infinity)
    );
  groups.dueBack.sort(
    (a, b) => (a.last?.start ?? Infinity) - (b.last?.start ?? Infinity)
  );
  // the newest people first; anyone whose date is not known after them, by name
  groups.other.sort(
    (a, b) =>
      (b.addedAt ?? -Infinity) - (a.addedAt ?? -Infinity) ||
      a.name.localeCompare(b.name)
  );
  if (justAdded) {
    for (const list of Object.values(groups)) {
      const i = list.findIndex(p => p.id === justAdded);
      if (i > 0) list.unshift(...list.splice(i, 1));
    }
  }
  return { groups, byId, bookedCount, groupOf };
}

/**
 * Search by name or by one of the artist's own tags ("latex" finds everyone tagged Latex allergy).
 * Contact details are never searched: the server may hold them back.
 */
export function searchPeople(people: People, query: string) {
  const q = normName(query);
  if (!q) return [];
  const found: { person: PersonSummary; group: GroupKey }[] = [];
  for (const { key } of GROUPS)
    for (const person of people.groups[key])
      if (
        normName(person.name).includes(q) ||
        person.tags.some(tag => normName(tag).includes(q))
      )
        found.push({ person, group: key });
  return found;
}

/* ---------------------------------------------------------------- tags */
/** The tags offered on every card. Each is a quiet chip the artist turns on; only they see it. */
export const TAG_SUGGESTIONS = [
  "Latex allergy",
  "Blood thinners",
  "Faints",
  "Sensitive skin",
  "Prefers quiet",
] as const;

/** The longest tag the server keeps. */
export const TAG_MAX = 40;

/** A tag as it is stored: trimmed, single spaces. */
export const cleanTag = (text: string) => text.trim().replace(/\s+/g, " ");

/** The same tag in another case is the same tag. */
export const sameTag = (a: string, b: string) => normName(a) === normName(b);

/**
 * The chips a card shows: the suggestions, then the artist's own tags in the order they came, each
 * once and marked on when the person has it.
 */
export function tagChoices(
  tags: readonly string[]
): { tag: string; on: boolean; own: boolean }[] {
  const out: { tag: string; on: boolean; own: boolean }[] = TAG_SUGGESTIONS.map(
    tag => ({ tag, on: tags.some(t => sameTag(t, tag)), own: false })
  );
  for (const tag of tags)
    if (!out.some(c => sameTag(c.tag, tag)))
      out.push({ tag, on: true, own: true });
  return out;
}

/** "Half sleeve, 1 of 4 sittings done"; one sitting: "Rose, done" or just its name. */
export function projectText(project: Project | null): string {
  if (!project) return "";
  return project.total > 1
    ? `${project.name}, ${project.done} of ${project.total} sittings done`
    : `${project.name}${project.done ? ", done" : ""}`;
}

/** Why someone not booked is in their row, in a few words. */
export function otherText(s: PersonSummary): string {
  if (s.unconfirmed) return "Not confirmed yet";
  if (s.comingUp || s.bookedBeyond) return "Has a sitting coming up";
  if (s.quoteSent) return "Quote sent";
  if (s.onWaitlist) return "On the waitlist";
  if (s.hasLead) return "Sent a request";
  return "Not booked";
}

/** The short line under an orb. This week gets its day and time on two lines. */
export function orbLines(
  s: PersonSummary,
  group: GroupKey,
  now: number,
  zone: string
): string[] {
  if (s.next)
    return group === "thisWeek"
      ? [fmtDay(s.next.start, now, zone), fmtTime(s.next.start, zone)]
      : [fmtDate(s.next.start, zone)];
  if (group === "dueBack")
    return [
      s.project?.unfinished
        ? `${s.project.done} of ${s.project.total} done`
        : s.last
          ? `${Math.floor(dayDiff(now, s.last.start, zone) / 7)} weeks ago`
          : "Due back",
    ];
  return [otherText(s)];
}

/** What a screen reader hears for an orb. */
export function orbLabel(
  s: PersonSummary,
  group: GroupKey,
  now: number,
  zone: string
): string {
  const parts = [s.name];
  if (s.project && (s.next || s.last)) parts.push(projectText(s.project));
  if (s.next) parts.push(`next sitting ${fmtDayTime(s.next.start, now, zone)}`);
  else if (group === "dueBack" && s.reason) parts.push(`due back: ${s.reason}`);
  else parts.push(otherText(s));
  return parts.join(", ");
}

export const peopleFound = (n: number) =>
  n === 1 ? "1 person found" : `${n} people found`;

export const bookedCaption = (n: number) =>
  `${n === 1 ? "client" : "clients"} booked in the next 8 weeks`;

/** Where the calendar is read from and to, from the artist's midnight: far enough back to see a last sitting, a year ahead. */
export function calendarRange(today0: number) {
  return {
    start: new Date(today0 - 540 * DAY),
    end: new Date(today0 + 366 * DAY),
  };
}
