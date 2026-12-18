/* Rules for the Aftercare sheet. Everything the client reads is the artist's own template
   (aftercare.getForBooking: its phases, their labels and instructions, and the day count the server
   works out from when the sitting was finished, or upcoming before the sitting). The daily check-in is
   kept with the booking (aftercare.checkIn), for that day only: the server works out the day. The
   artist can read the check-ins on the sitting but is not notified; Worried offers a message the
   client sends themselves. */
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import type { Tone } from "../controls";

export interface CarePhase {
  id: number;
  fromDay: number;
  toDay: number;
  label: string;
  instruction: string;
  sortOrder?: number | null;
}

export interface Care {
  phases: CarePhase[];
  totalDays: number;
  /** The day of healing, 1 on the day of the sitting. */
  day: number;
  healed: boolean;
  /** The sitting is still to come: the plan is shown ahead of it, with no day and no check-in. */
  upcoming: boolean;
  /** Index of today's phase (the first phase before the sitting), -1 with no phases. */
  index: number;
}

/** The template's phases in day order, and today's place in them. */
export function careOf(input: {
  phases?: CarePhase[] | null;
  totalDays: number;
  daysSince: number;
  isHealed: boolean;
  upcoming?: boolean | null;
}): Care {
  const phases = [...(input.phases ?? [])].sort(
    (a, b) => a.fromDay - b.fromDay || (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
  );
  const totalDays = Math.max(
    1,
    input.totalDays || phases[phases.length - 1]?.toDay || 1
  );
  const upcoming = !!input.upcoming;
  if (upcoming)
    return {
      phases,
      totalDays,
      day: 0,
      healed: false,
      upcoming,
      index: phases.length ? 0 : -1,
    };
  const day = Math.max(1, Math.min(input.daysSince, totalDays));
  let index = phases.findIndex(p => day >= p.fromDay && day <= p.toDay);
  if (index < 0 && phases.length)
    index = day < phases[0].fromDay ? 0 : phases.length - 1;
  return { phases, totalDays, day, healed: input.isHealed, upcoming, index };
}

/** An instruction as numbered steps: one per sentence, as the artist wrote them. */
export function steps(instruction: string): string[] {
  const parts = instruction
    .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map(s => s.trim())
    .filter(Boolean);
  return parts.length ? parts : [instruction.trim()].filter(Boolean);
}

/* ---------------------------------------------------------------- the ring */
export interface Arc {
  d: string;
  /** How far the arc is filled, 0 to 1. */
  fill: number;
  fillD: string | null;
  now: boolean;
}

/** The ring's arcs: one per phase, filled up to today, with a small gap between phases. */
export function careArcs(
  care: Care,
  size: number,
  stroke: number,
  gapDeg = 3.2
): { arcs: Arc[]; marker: [number, number] | null; r: number } {
  const r = (size - stroke) / 2 - 4;
  const c = size / 2;
  const pt = (deg: number): [number, number] => {
    const t = ((deg - 90) * Math.PI) / 180;
    return [c + r * Math.cos(t), c + r * Math.sin(t)];
  };
  const path = (a0: number, a1: number) => {
    const p = pt(a0);
    const q = pt(a1);
    return `M${p[0].toFixed(2)} ${p[1].toFixed(2)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${q[0].toFixed(2)} ${q[1].toFixed(2)}`;
  };
  const total = care.totalDays;
  const day = care.healed ? total : care.day;
  let marker: [number, number] | null = null;
  const arcs = care.phases.map((ph, i) => {
    const a0 = ((ph.fromDay - 1) / total) * 360 + gapDeg / 2;
    const a1 = (ph.toDay / total) * 360 - gapDeg / 2;
    const span = ph.toDay - ph.fromDay + 1;
    const fill = Math.max(0, Math.min(1, (day - (ph.fromDay - 1)) / span));
    const now = !care.healed && !care.upcoming && i === care.index;
    if (now) marker = pt(a0 + (a1 - a0) * fill);
    return {
      d: path(a0, a1),
      fill,
      // a sliver shorter than the marker would only show as a stub beside it
      fillD:
        fill >= 1 || (a1 - a0) * fill > 12
          ? path(a0, a0 + (a1 - a0) * fill)
          : null,
      now,
    };
  });
  return { arcs, marker, r };
}

/* ---------------------------------------------------------------- the check-in, kept with the booking */
export const CHECK_INS = ["All good", "A bit red", "Worried"] as const;
export type CheckIn = (typeof CHECK_INS)[number];
/** A check-in as the server keeps it. */
export type CheckInState = "good" | "red" | "worried";

export const CHECK_IN_STATE: Record<CheckIn, CheckInState> = {
  "All good": "good",
  "A bit red": "red",
  Worried: "worried",
};
const CHECK_IN_TONE: Record<CheckInState, Tone> = {
  good: "paid",
  red: "waiting",
  worried: "attention",
};

/** The words for a stored check-in, or null for anything else. */
export function checkInOf(state: unknown): CheckIn | null {
  return CHECK_INS.find(c => CHECK_IN_STATE[c] === state) ?? null;
}
/** The dot's tone for a stored check-in. */
export function checkInTone(state: CheckInState): Tone {
  return CHECK_IN_TONE[state];
}

/** One stored check-in, as aftercare.checkIns returns it. */
export interface StoredCheckIn {
  day: number;
  state: CheckInState;
  note: string | null;
  createdAt: string;
}

/**
 * Today's check-in on a finished sitting: read from the server (aftercare.checkIns) and written
 * there (aftercare.checkIn), which works the day out itself. The tapped answer shows at once and
 * goes back to the stored one if saving fails. `savedDay` is the day the server kept it against:
 * when that is not `day` (the sheet stayed open past local midnight), the plan is read again so the
 * sheet moves to the server's day. Nothing is read or written while `enabled` is false.
 */
export function useCheckIn(appointmentId: number, day: number, enabled = true) {
  const utils = trpc.useUtils();
  const list = trpc.aftercare.checkIns.useQuery(
    { appointmentId },
    { enabled: enabled && appointmentId > 0 }
  );
  const save = trpc.aftercare.checkIn.useMutation();
  const [picked, setPicked] = useState<CheckIn | null>(null);
  const rows = (list.data ?? []) as StoredCheckIn[];
  const stored = checkInOf(rows.find(r => r.day === day)?.state);
  const write = (value: CheckIn) => {
    setPicked(value);
    save.mutate(
      { appointmentId, state: CHECK_IN_STATE[value] },
      {
        onSuccess: saved => {
          void utils.aftercare.checkIns.invalidate({ appointmentId });
          if (saved && saved.day !== day)
            void utils.aftercare.getForBooking.invalidate({ appointmentId });
        },
        onError: () => setPicked(null),
      }
    );
  };
  return {
    value: picked ?? stored,
    write,
    /** The day the last answer was kept against, once the server has kept it. */
    savedDay: save.data?.day ?? null,
    saving: save.isPending,
    error: save.error,
    loading: list.isLoading && enabled,
  };
}
