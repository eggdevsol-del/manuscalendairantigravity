/* Pure rules for the Aftercare sheet. Everything the client reads is the artist's own template
   (aftercare.getForBooking: its phases, their labels and instructions, and the day count the server
   works out from when the sitting was finished). The daily check-in is kept on this device only: the
   app has nowhere on the server to keep it, so it never reaches the artist unless the client sends a
   message. */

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
  /** Index of today's phase, -1 when the day falls outside every phase. */
  index: number;
}

/** The template's phases in day order, and today's place in them. */
export function careOf(input: {
  phases?: CarePhase[] | null;
  totalDays: number;
  daysSince: number;
  isHealed: boolean;
}): Care {
  const phases = [...(input.phases ?? [])].sort(
    (a, b) => a.fromDay - b.fromDay || (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
  );
  const totalDays = Math.max(
    1,
    input.totalDays || phases[phases.length - 1]?.toDay || 1
  );
  const day = Math.max(1, Math.min(input.daysSince, totalDays));
  let index = phases.findIndex(p => day >= p.fromDay && day <= p.toDay);
  if (index < 0 && phases.length)
    index = day < phases[0].fromDay ? 0 : phases.length - 1;
  return { phases, totalDays, day, healed: input.isHealed, index };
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
    const now = !care.healed && i === care.index;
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

/* ---------------------------------------------------------------- the check-in, on this device */
export const CHECK_INS = ["All good", "A bit red", "Worried"] as const;
export type CheckIn = (typeof CHECK_INS)[number];

const key = (appointmentId: number, day: number) =>
  `tattoi-aftercare-checkin:${appointmentId}:${day}`;

export function readCheckIn(
  appointmentId: number,
  day: number
): CheckIn | null {
  try {
    const v = localStorage.getItem(key(appointmentId, day));
    return (CHECK_INS as readonly string[]).includes(v ?? "")
      ? (v as CheckIn)
      : null;
  } catch {
    return null;
  }
}
export function writeCheckIn(
  appointmentId: number,
  day: number,
  value: CheckIn | null
) {
  try {
    if (value) localStorage.setItem(key(appointmentId, day), value);
    else localStorage.removeItem(key(appointmentId, day));
  } catch {
    /* private browsing: the choice lasts while the sheet is open */
  }
}
