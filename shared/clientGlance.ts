/* The client card's "At a glance" strip: where a client's conversation with the artist stands, put
   together only from stored records (their request, quotes, sittings, forms, payment links, move
   requests and who wrote last). Nothing here is generated or guessed: a line the records cannot
   answer is left out. The server's projects.clientWorkspace and the practice preview both build it
   with this one function, so they answer alike. Times go out as ISO instants; money in cents. */

export type GlanceStage =
  | "request"
  | "quoted"
  | "lapsed"
  | "deposit"
  | "booked"
  | "done"
  | "finished";

export interface ClientGlance {
  /** The artist's own zone, to say every date and time in. */
  timeZone: string;
  /** What they asked for. Null when nothing is stored, or when their details are held back. */
  idea: {
    style: string | null;
    size: string | null;
    placement: string | null;
    /** The first line of their own request, trimmed to about 90 characters. */
    firstLine: string | null;
  } | null;
  /** Where things stand; heldUntil is set only for a quote that holds its dates. */
  stage: {
    kind: GlanceStage;
    heldUntil: string | null;
    /** Finished, with this much still to pay on their finished sittings. Left out when nothing is. */
    owingCents?: number;
  } | null;
  /** Their next sitting and what is still owed on it, from the sitting's own amounts. */
  next: {
    appointmentId: number;
    startsAt: string;
    /** The artist's own zone, to say the date and time in. */
    timeZone: string;
    paidCents: number;
    remainingCents: number;
    /** False for a date still waiting to be confirmed (on its deposit): it is not booked yet. */
    confirmed: boolean;
  } | null;
  waiting: {
    /** Consent forms still to sign for sittings that are still on. */
    unsignedForms: number;
    /** A payment link that is out and not paid yet. sentAt and seenAt are the artist's tracking. */
    openLink: {
      amountCents: number;
      sentAt: string | null;
      seenAt: string | null;
    } | null;
    /** The client asked to move a sitting and the artist has not answered yet. */
    moveAsked: { appointmentId: number; startsAt: string } | null;
  };
  /** Who wrote last in the thread, and when. System lines do not count. */
  lastContact: { from: "artist" | "client"; at: string } | null;
}

/** A stored time ("YYYY-MM-DD HH:MM:SS" in UTC, an ISO string or a Date) as milliseconds, or null. */
export function glanceTime(value: unknown): number | null {
  if (value instanceof Date)
    return Number.isFinite(+value) ? value.getTime() : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim().replace(" ", "T");
  const at = Date.parse(
    /([zZ]|[+-]\d\d:?\d\d)$/.test(text) ? text : `${text}Z`
  );
  return Number.isFinite(at) ? at : null;
}
const isoOf = (value: unknown) => {
  const at = glanceTime(value);
  return at == null ? null : new Date(at).toISOString();
};

export const FIRST_LINE_MAX = 90;
/** Style, size and placement are free text too: each is kept to about 40 characters. */
export const FACT_MAX = 40;

/** The first written line of a text, spaces tidied, cut at a word near 90 characters with "…". */
export function firstLineOf(
  text: string | null | undefined,
  max = FIRST_LINE_MAX
): string | null {
  const line = (text ?? "")
    .split(/\r?\n/)
    .map(l => l.replace(/\s+/g, " ").trim())
    .find(Boolean);
  if (!line) return null;
  const chars = Array.from(line);
  if (chars.length <= max) return line;
  const cut = chars.slice(0, max - 1).join("");
  const space = cut.lastIndexOf(" ");
  const kept = space > max * 0.6 ? cut.slice(0, space) : cut;
  return `${kept.replace(/[\s,.;:–—-]+$/, "")}…`;
}

/** Styles as stored on a request: a JSON array of names, or a plain string. */
export function stylesOf(raw: unknown, most = 2): string | null {
  let list: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return null;
    try {
      list = JSON.parse(text);
    } catch {
      list = [text];
    }
  }
  if (typeof list === "string") list = [list];
  if (!Array.isArray(list)) return null;
  const names = list
    .filter((s): s is string => typeof s === "string")
    .map(s => s.trim())
    .filter(Boolean);
  return names.length ? names.slice(0, most).join(", ") : null;
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

export interface GlanceInput {
  now: number;
  /** The artist's zone (their Business details), already checked. */
  timeZone: string;
  /** False when the server holds their details back: then only status facts are given. */
  profileAvailable: boolean;
  /** Their requests to this artist (leads), any order. */
  leads: {
    id: number;
    status?: string | null;
    stylePreferences?: unknown;
    estimatedSize?: string | null;
    placement?: string | null;
    projectDescription?: string | null;
    createdAt?: unknown;
  }[];
  /** The first text they wrote in the thread, for when no request says what they want. */
  firstClientText?: string | null;
  /** The artist's quotes to them (sessionPlans), any order. */
  plans: {
    id: number;
    status: string;
    expiresAt?: unknown;
    createdAt?: unknown;
    acceptedAt?: unknown;
    source?: string | null;
  }[];
  /** Their sittings with the artist, any order. */
  sittings: {
    id: number;
    startTime: unknown;
    /** When it ends: a sitting under way today is still the next one until it ends. */
    endTime?: unknown;
    status: string;
    paidCents: number;
    remainingCents: number;
    completedAt?: unknown;
    sessionPlanId?: number | null;
  }[];
  forms: { status: string; appointmentId?: number | null }[];
  /** Their payment links, any status, any order. */
  paymentLinks: {
    id: number;
    status: string;
    amountCents: number;
    expiresAt?: unknown;
    createdAt?: unknown;
    lastSentAt?: unknown;
    seenAt?: unknown;
  }[];
  /** Move requests on their sittings, any status, any order. */
  moves: {
    id: number;
    appointmentId: number;
    status: string;
    initiator?: string | null;
    startsAt: unknown;
    expiresAt: unknown;
  }[];
  /** The thread's messages without their words: who sent each, its type and when. The newest one the
   *  artist or the client wrote is enough. */
  messages: {
    id: number;
    senderId: string;
    messageType?: string | null;
    createdAt: unknown;
  }[];
  artistId: string;
  clientId: string;
}

/** Sittings still on: a confirmed one, or a date still waiting on its deposit. */
const LIVE = new Set(["pending", "confirmed"]);
/** A quote that ended without a sitting: the client said no, the artist took it back or refunded it. */
const CLOSED_PLAN = new Set(["declined", "withdrawn", "refunded"]);
const newest = <T>(rows: T[], key: (row: T) => number) =>
  rows.reduce<T | null>(
    (top, r) => (!top || key(r) > key(top) ? r : top),
    null
  );

/** The "At a glance" facts for one client, from their stored records only. */
export function clientGlance(input: GlanceInput): ClientGlance {
  const { now } = input;
  const startOf = (s: GlanceInput["sittings"][number]) =>
    glanceTime(s.startTime) ?? NaN;

  // ── next sitting: not cancelled, not done and not ended (as the People list reads it), so a
  // sitting under way today is still the one to talk about. A date still waiting to be confirmed is
  // shown as that, and never counts as booked.
  const endOf = (s: GlanceInput["sittings"][number]) =>
    glanceTime(s.endTime) ?? startOf(s);
  const upcoming = input.sittings
    .filter(s => LIVE.has(s.status) && endOf(s) > now)
    .sort((a, b) => startOf(a) - startOf(b));
  const nearest = upcoming[0] ?? null;
  const next = nearest
    ? {
        appointmentId: nearest.id,
        startsAt: new Date(startOf(nearest)).toISOString(),
        timeZone: input.timeZone,
        paidCents: Math.max(0, Math.round(nearest.paidCents || 0)),
        remainingCents: Math.max(0, Math.round(nearest.remainingCents || 0)),
        confirmed: nearest.status === "confirmed",
      }
    : null;
  /** The next confirmed sitting: only that one makes them booked. */
  const booked = upcoming.find(s => s.status === "confirmed") ?? null;

  // ── where it stands
  const quotes = input.plans.filter(p => (p.source ?? "quote") !== "booknow");
  const planAt = (p: GlanceInput["plans"][number]) =>
    glanceTime(p.createdAt) ?? p.id;
  const holdOf = (p: GlanceInput["plans"][number]) => glanceTime(p.expiresAt);
  const openQuote = newest(
    quotes.filter(
      p => p.status === "pending" && !((holdOf(p) ?? Infinity) <= now)
    ),
    planAt
  );
  const lapsedQuote = newest(
    quotes.filter(
      p =>
        p.status === "lapsed" ||
        (p.status === "pending" && (holdOf(p) ?? Infinity) <= now)
    ),
    planAt
  );
  const finishedAt = input.sittings
    .filter(s => s.status === "completed")
    .map(s => glanceTime(s.completedAt) ?? startOf(s))
    .filter(Number.isFinite)
    .reduce((top, t) => Math.max(top, t), -Infinity);
  const acceptedUnbooked = newest(
    input.plans.filter(
      p =>
        p.status === "accepted" &&
        !input.sittings.some(
          s =>
            s.sessionPlanId === p.id &&
            (s.status === "completed" || startOf(s) <= now)
        )
    ),
    p => glanceTime(p.acceptedAt) ?? planAt(p)
  );
  const lead = newest(
    input.leads.filter(l => l.status !== "lost" && l.status !== "archived"),
    l => glanceTime(l.createdAt) ?? l.id
  );

  let stage: ClientGlance["stage"] = null;
  if (booked) {
    // a deposit is in and a balance is still to come; otherwise they are simply booked in
    const paid = Math.round(booked.paidCents || 0);
    const remaining = Math.round(booked.remainingCents || 0);
    stage = {
      kind: paid > 0 && remaining > 0 ? "deposit" : "booked",
      heldUntil: null,
    };
  } else if (openQuote) {
    const hold = holdOf(openQuote);
    stage = {
      kind: "quoted",
      heldUntil: hold == null ? null : new Date(hold).toISOString(),
    };
  } else {
    // nothing live: the most recent of a paid quote waiting for dates, a lapsed quote, a finished
    // sitting, a confirmed sitting whose time has passed without being marked finished ("done"), a
    // request, or something that ended things (a quote declined, withdrawn or refunded, a no-show, an
    // unpaid date whose time passed). That last kind has no word of its own, so when it is the newest
    // the line is left out rather than calling an old request fresh.
    const candidates: { kind: GlanceStage | "closed"; at: number }[] = [];
    if (acceptedUnbooked)
      candidates.push({
        kind: "deposit",
        at: glanceTime(acceptedUnbooked.acceptedAt) ?? planAt(acceptedUnbooked),
      });
    if (lapsedQuote)
      candidates.push({ kind: "lapsed", at: planAt(lapsedQuote) });
    // Finished is dated by when it was marked, so compare by booked times before using it: a
    // newer sitting whose time passed without being marked outranks an older one marked late.
    const lastEnd = (keep: (s: (typeof input.sittings)[number]) => boolean) =>
      input.sittings
        .filter(keep)
        .map(endOf)
        .filter(Number.isFinite)
        .reduce((top, t) => Math.max(top, t), -Infinity);
    const lastCompletedEnd = lastEnd(s => s.status === "completed");
    const lastUnmarkedEnd = lastEnd(
      s => s.status === "confirmed" && endOf(s) <= now
    );
    if (Number.isFinite(finishedAt) && !(lastUnmarkedEnd > lastCompletedEnd))
      candidates.push({ kind: "finished", at: finishedAt });
    if (lead)
      candidates.push({
        kind: "request",
        at: glanceTime(lead.createdAt) ?? -Infinity,
      });
    for (const p of input.plans)
      if (CLOSED_PLAN.has(p.status))
        candidates.push({
          kind: "closed",
          at: glanceTime(p.acceptedAt) ?? planAt(p),
        });
    for (const s of input.sittings) {
      const end = endOf(s);
      if (!Number.isFinite(end)) continue;
      if (s.status === "no-show") candidates.push({ kind: "closed", at: end });
      else if (s.status === "confirmed" && end <= now)
        candidates.push({ kind: "done", at: end });
      else if (LIVE.has(s.status) && end <= now)
        candidates.push({ kind: "closed", at: end });
    }
    // on a tie the later step wins: a finish over the request that led to it
    const order: (GlanceStage | "closed")[] = [
      "request",
      "closed",
      "lapsed",
      "deposit",
      "done",
      "finished",
    ];
    const best = candidates.reduce<(typeof candidates)[number] | null>(
      (top, c) =>
        !top ||
        c.at > top.at ||
        (c.at === top.at && order.indexOf(c.kind) > order.indexOf(top.kind))
          ? c
          : top,
      null
    );
    if (best && best.kind !== "closed") {
      stage = { kind: best.kind, heldUntil: null };
      // the same money Home and Money say is still to collect
      const owingCents = input.sittings
        .filter(s => s.status === "completed")
        .reduce(
          (sum, s) => sum + Math.max(0, Math.round(s.remainingCents || 0)),
          0
        );
      if (best.kind === "finished" && owingCents > 0)
        stage.owingCents = owingCents;
    }
  }

  // ── waiting on
  const liveSitting = new Set(
    input.sittings.filter(s => LIVE.has(s.status)).map(s => s.id)
  );
  const unsignedForms = input.forms.filter(
    f =>
      f.status === "pending" &&
      (f.appointmentId == null || liveSitting.has(f.appointmentId))
  ).length;
  const link = newest(
    input.paymentLinks.filter(
      r =>
        r.status === "pending" &&
        !((glanceTime(r.expiresAt) ?? Infinity) <= now)
    ),
    r => r.id
  );
  const openLink = link
    ? {
        amountCents: Math.round(link.amountCents),
        sentAt: isoOf(link.lastSentAt ?? link.createdAt),
        seenAt: isoOf(link.seenAt),
      }
    : null;
  const move = newest(
    input.moves.filter(
      m =>
        m.status === "pending" &&
        m.initiator === "client" &&
        (glanceTime(m.expiresAt) ?? -Infinity) > now &&
        liveSitting.has(m.appointmentId)
    ),
    m => m.id
  );
  const moveStarts = move ? isoOf(move.startsAt) : null;
  const moveAsked =
    move && moveStarts
      ? { appointmentId: move.appointmentId, startsAt: moveStarts }
      : null;

  // ── last contact: the newest message either of them wrote
  const written = input.messages.filter(
    m =>
      m.messageType !== "system" &&
      (m.senderId === input.artistId || m.senderId === input.clientId) &&
      glanceTime(m.createdAt) != null
  );
  const last = newest(written, m => glanceTime(m.createdAt)! * 1e6 + m.id);
  const lastContact = last
    ? {
        from:
          last.senderId === input.clientId
            ? ("client" as const)
            : ("artist" as const),
        at: isoOf(last.createdAt)!,
      }
    : null;

  // ── the idea: only when their details are open to the artist
  let idea: ClientGlance["idea"] = null;
  if (input.profileAvailable) {
    // what they asked for stays true after a request is closed, so any request counts here
    const asked = newest(input.leads, l => glanceTime(l.createdAt) ?? l.id);
    // free text from the request: kept to one short line each, so the strip stays a glance
    const style = firstLineOf(stylesOf(asked?.stylePreferences), FACT_MAX);
    const size = firstLineOf(text(asked?.estimatedSize), FACT_MAX);
    const placement = firstLineOf(text(asked?.placement), FACT_MAX);
    const firstLine =
      firstLineOf(asked?.projectDescription) ??
      firstLineOf(input.firstClientText);
    if (style || size || placement || firstLine)
      idea = { style, size, placement, firstLine };
  }

  return {
    timeZone: input.timeZone,
    idea,
    stage,
    next,
    waiting: { unsignedForms, openLink, moveAsked },
    lastContact,
  };
}
