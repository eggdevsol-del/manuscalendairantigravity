/* Pure rules for People: who is in which row, their next and last sitting, how far a project has come
   and why someone is due back. Worked out from the client list and the artist's calendar, the rows the
   server already sends, so it can be tested without the API. */
import {
  dayDiff,
  fmtDate,
  fmtDay,
  fmtDayTime,
  fmtTime,
  type HomeSitting,
} from "../home/homeData";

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
  hasUpcoming?: boolean | null;
  hasLead?: boolean | null;
  profileAvailable?: boolean | null;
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
  hasLead: boolean;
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

/** One person: their sittings in the calendar, and what the client list says. */
export function summarise(
  person: PersonInput,
  sittings: HomeSitting[],
  now: number,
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
  const project = ref ? projectOf(ref, mine, !!next) : null;
  const name = (person.name || "").trim() || "Client";
  // the server's hasUpcoming counts confirmed sittings too, so only the calendar can say one is not
  const unconfirmed = calendarReady && !next && !!person.hasUpcoming;
  const comingUp = !calendarReady && !!person.hasUpcoming;
  let reason: string | null = null;
  if (!next && !unconfirmed && !comingUp) {
    if (project?.unfinished)
      reason = `${project.name} unfinished, ${project.done} of ${project.total} done`;
    else if (last && dayDiff(now, last.start) >= DUE_BACK_DAYS)
      reason = `Last sitting ${Math.floor(dayDiff(now, last.start) / 7)} weeks ago`;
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
    hasLead: !!person.hasLead,
    reason,
  };
}

/**
 * People in calm rows: booked this week, this month, later; then due back (a project left unfinished,
 * or a last sitting about 12 weeks ago), then everyone else. Someone just added comes first in their row.
 */
export function readPeople(
  clients: (PersonInput | null | undefined)[],
  sittings: HomeSitting[],
  now: number,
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
    const s = summarise(person, sittings, now, calendarReady);
    byId.set(s.id, s);
    let key: GroupKey;
    if (s.next) {
      const n = Math.max(0, dayDiff(s.next.start, now));
      if (n < BOOKED_DAYS) bookedCount++;
      key = n < 7 ? "thisWeek" : n < 31 ? "thisMonth" : "later";
    } else key = s.reason ? "dueBack" : "other";
    groups[key].push(s);
    groupOf.set(s.id, key);
  }
  for (const key of ["thisWeek", "thisMonth", "later"] as const)
    groups[key].sort((a, b) => a.next!.start - b.next!.start);
  groups.dueBack.sort(
    (a, b) => (a.last?.start ?? Infinity) - (b.last?.start ?? Infinity)
  );
  groups.other.sort((a, b) => a.name.localeCompare(b.name));
  if (justAdded) {
    for (const list of Object.values(groups)) {
      const i = list.findIndex(p => p.id === justAdded);
      if (i > 0) list.unshift(...list.splice(i, 1));
    }
  }
  return { groups, byId, bookedCount, groupOf };
}

/** Name search. Contact details are never searched: the server may hold them back. */
export function searchPeople(people: People, query: string) {
  const q = normName(query);
  if (!q) return [];
  const found: { person: PersonSummary; group: GroupKey }[] = [];
  for (const { key } of GROUPS)
    for (const person of people.groups[key])
      if (normName(person.name).includes(q)) found.push({ person, group: key });
  return found;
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
  if (s.comingUp) return "Has a sitting coming up";
  if (s.hasLead) return "Sent a request";
  return "Not booked";
}

/** The short line under an orb. This week gets its day and time on two lines. */
export function orbLines(
  s: PersonSummary,
  group: GroupKey,
  now: number
): string[] {
  if (s.next)
    return group === "thisWeek"
      ? [fmtDay(s.next.start, now), fmtTime(s.next.start)]
      : [fmtDate(s.next.start)];
  if (group === "dueBack")
    return [
      s.project?.unfinished
        ? `${s.project.done} of ${s.project.total} done`
        : s.last
          ? `${Math.floor(dayDiff(now, s.last.start) / 7)} weeks ago`
          : "Due back",
    ];
  return [otherText(s)];
}

/** What a screen reader hears for an orb. */
export function orbLabel(
  s: PersonSummary,
  group: GroupKey,
  now: number
): string {
  const parts = [s.name];
  if (s.project && (s.next || s.last)) parts.push(projectText(s.project));
  if (s.next) parts.push(`next sitting ${fmtDayTime(s.next.start, now)}`);
  else if (group === "dueBack" && s.reason) parts.push(`due back: ${s.reason}`);
  else parts.push(otherText(s));
  return parts.join(", ");
}

export const peopleFound = (n: number) =>
  n === 1 ? "1 person found" : `${n} people found`;

export const bookedCaption = (n: number) =>
  `${n === 1 ? "client" : "clients"} booked in the next 8 weeks`;

/** Where the calendar is read from and to: far enough back to see a last sitting, a year ahead. */
export function calendarRange(today0: number) {
  return {
    start: new Date(today0 - 540 * DAY),
    end: new Date(today0 + 366 * DAY),
  };
}
