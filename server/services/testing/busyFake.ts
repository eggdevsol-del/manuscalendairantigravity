/* JavaScript stand-ins for the busy-time queries that use raw SQL (DATE_ADD, subqueries), run over a
   memoryDb. They follow busyTime.ts rule for rule; busyTime.test.ts checks the real SQL. */
import type {
  BusyKind,
  BusyOptions,
  BusyRange,
  OverlappingPlan,
} from "../busyTime";
import type { MemoryDb } from "./memoryDb";

/** busyTime's WRITER_KINDS, repeated so this file never loads the module it stands in for. */
export const FAKE_WRITER_KINDS: readonly BusyKind[] = [
  "sitting",
  "hold",
  "quote",
  "offer",
];

const at = (value: unknown) => {
  const text = String(value);
  return new Date(/[zZ]$/.test(text) ? text : `${text.replace(" ", "T")}Z`);
};
const overlaps = (start: Date, end: Date, s: Date, e: Date) =>
  +s < +end && +e > +start;
const memory = (db: any): MemoryDb => {
  if (!db?.__memory) throw new Error("busyFake needs a memoryDb handle");
  return db.__memory;
};

function groupPlans(
  m: MemoryDb,
  artistId: string,
  group: string | null | undefined
) {
  if (!group) return new Set<number>();
  return new Set(
    (m.tables.waitlist_entries ?? [])
      .filter(
        e =>
          e.artistId === artistId &&
          e.offerGroupId === String(group) &&
          e.sessionPlanId
      )
      .map(e => e.sessionPlanId as number)
  );
}

export async function firstBusyConflict(
  db: any,
  artistId: string,
  start: Date,
  end: Date,
  opts: BusyOptions = {}
): Promise<BusyRange | null> {
  const m = memory(db);
  const now = opts.now ?? new Date();
  const kinds: readonly BusyKind[] = opts.kinds ?? FAKE_WRITER_KINDS;
  if (kinds.includes("sitting"))
    for (const a of m.tables.appointments ?? []) {
      if (a.artistId !== artistId || a.status === "cancelled") continue;
      // as busyTime.ts: a no-show's time is free unless freeNoShows is false
      if (a.status === "no-show" && opts.freeNoShows !== false) continue;
      if (opts.excludeAppointmentId && a.id === opts.excludeAppointmentId)
        continue;
      if (overlaps(start, end, at(a.startTime), at(a.endTime)))
        return {
          kind: "sitting",
          start: at(a.startTime),
          end: at(a.endTime),
          appointmentId: a.id,
        };
    }
  if (kinds.includes("hold"))
    for (const r of m.tables.reschedule_requests ?? []) {
      if (
        r.artistId !== artistId ||
        r.status !== "pending" ||
        +at(r.expiresAt) <= +now
      )
        continue;
      if (overlaps(start, end, at(r.startsAt), at(r.endsAt)))
        return {
          kind: "hold",
          start: at(r.startsAt),
          end: at(r.endsAt),
          expiresAt: at(r.expiresAt),
        };
    }
  if (kinds.includes("quote")) {
    const skip = groupPlans(m, artistId, opts.excludeOfferGroupId as string);
    for (const plan of m.tables.sessionPlans ?? []) {
      if (
        plan.artistId !== artistId ||
        plan.status !== "pending" ||
        !plan.expiresAt
      )
        continue;
      if (+at(plan.expiresAt) <= +now) continue;
      if ((opts.excludePlanIds ?? []).includes(plan.id) || skip.has(plan.id))
        continue;
      for (const item of m.tables.sessionPlanItems ?? []) {
        if (item.sessionPlanId !== plan.id) continue;
        const s = at(item.startsAt);
        const e = new Date(+s + item.durationMinutes * 60000);
        if (overlaps(start, end, s, e))
          return {
            kind: "quote",
            start: s,
            end: e,
            planId: plan.id,
            clientId: plan.clientId,
            expiresAt: at(plan.expiresAt),
          };
      }
    }
  }
  if (kinds.includes("offer"))
    for (const w of m.tables.waitlist_entries ?? []) {
      if (
        w.artistId !== artistId ||
        w.status !== "offered" ||
        !w.expiresAt ||
        !w.startsAt
      )
        continue;
      if (+at(w.expiresAt) <= +now) continue;
      if ((opts.excludeEntryIds ?? []).includes(w.id)) continue;
      if (
        opts.excludeOfferGroupId &&
        w.offerGroupId === String(opts.excludeOfferGroupId)
      )
        continue;
      const s = at(w.startsAt);
      const e = new Date(+s + w.durationMinutes * 60000);
      if (overlaps(start, end, s, e))
        return {
          kind: "offer",
          start: s,
          end: e,
          entryId: w.id,
          expiresAt: at(w.expiresAt),
        };
    }
  return null;
}

function overlappingPlans(
  db: any,
  artistId: string,
  ranges: readonly { start: Date; end: Date }[],
  exclude: readonly number[],
  checkoutOnly: boolean
): OverlappingPlan[] {
  const m = memory(db);
  return (m.tables.sessionPlans ?? [])
    .filter(
      p =>
        p.artistId === artistId &&
        p.status === "pending" &&
        !exclude.includes(p.id)
    )
    .filter(p => !checkoutOnly || p.stripeSessionId)
    .filter(p =>
      (m.tables.sessionPlanItems ?? []).some(item => {
        if (item.sessionPlanId !== p.id) return false;
        const s = at(item.startsAt);
        const e = new Date(+s + item.durationMinutes * 60000);
        return ranges.some(r => overlaps(r.start, r.end, s, e));
      })
    )
    .sort((a, b) => a.id - b.id)
    .map(p => ({
      id: p.id,
      clientId: p.clientId,
      conversationId: p.conversationId ?? null,
      stripeSessionId: p.stripeSessionId ?? null,
    }));
}

export async function overlappingCheckouts(
  db: any,
  artistId: string,
  ranges: readonly { start: Date; end: Date }[],
  exclude: readonly number[] = []
) {
  return overlappingPlans(db, artistId, ranges, exclude, true);
}
export async function overlappingPendingPlans(
  db: any,
  artistId: string,
  ranges: readonly { start: Date; end: Date }[],
  exclude: readonly number[] = []
) {
  return overlappingPlans(db, artistId, ranges, exclude, false);
}
