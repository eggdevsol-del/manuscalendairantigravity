/* Practice answers for the free-time reads, so the practice preview's Move, Quote and Calendar pick
   screens behave as they do live without a request: appointments.freeSlots worked out by the same
   engine the server uses (shared/freeTime) from the practice hours and sittings, and an empty
   sessionPlans.artistBoard (the practice client's quote becomes a sitting as soon as it is sent).

   Wired in shared/practiceBusinessControls.ts by adding both paths to BUSINESS_QUERIES and:
     case "appointments.freeSlots":
       return practiceFreeSlots(c.settings, c.sessions, input);
     case "sessionPlans.artistBoard":
       return practiceArtistBoard(); */
import { addDays, dayKeyOf, daySlots, instantMs } from "./freeTime";
import { getBusinessTimezone } from "./utils/timezone";

const MIN = 60000;
const WINDOW_MS = 56 * 24 * 3600000 + 3600000;

export interface PracticeFreeSlotsInput {
  from: Date | string;
  to: Date | string;
  minutes: number;
  excludeAppointmentId?: number;
  excludePlanId?: number;
  step?: 15 | 30 | 60;
}

/** appointments.freeSlots for the practice diary, in the live answer's shape. */
export function practiceFreeSlots(
  settings: { workSchedule?: unknown; timeZone?: string | null },
  sittings: readonly {
    id?: number;
    startTime?: string | Date;
    endTime?: string | Date;
    status?: string | null;
    clientName?: string | null;
  }[],
  input: PracticeFreeSlotsInput,
  now: number = Date.now()
) {
  const from = instantMs(input.from);
  const to = instantMs(input.to);
  if (!(to > from) || to - from > WINDOW_MS)
    throw new Error("Ask for 56 days or fewer at a time.");
  const timeZone = getBusinessTimezone(settings.timeZone);
  const minutes = Math.round(input.minutes);
  const busy = sittings.flatMap(row => {
    if (row.status === "cancelled" || row.id === input.excludeAppointmentId)
      return [];
    const start = instantMs(row.startTime ?? "");
    const end = instantMs(row.endTime ?? "");
    if (!Number.isFinite(start) || !(end > start)) return [];
    if (!(start < to + minutes * MIN && end > from)) return [];
    return [{ row, start, end }];
  });
  const ctx = {
    workSchedule: settings.workSchedule,
    timeZone,
    now,
    busy: busy.map(b => ({ start: b.start, end: b.end })),
  };
  const slots: { start: string; end: string }[] = [];
  const last = dayKeyOf(to - 1, timeZone);
  for (let key = dayKeyOf(from, timeZone); key <= last; key = addDays(key, 1))
    for (const slot of daySlots(ctx, key, minutes, {
      step: input.step ?? 30,
      leadMinutes: 60,
    }))
      if (slot.start >= from && slot.start < to)
        slots.push({
          start: new Date(slot.start).toISOString(),
          end: new Date(slot.end).toISOString(),
        });
  return {
    timeZone,
    slots,
    busy: busy.map(b => ({
      kind: "sitting" as const,
      start: new Date(b.start).toISOString(),
      end: new Date(b.end).toISOString(),
      appointmentId: b.row.id ?? null,
      planId: null,
      entryId: null,
      offerGroupId: null,
      clientId: null,
      clientName: b.row.clientName ?? null,
      expiresAt: null,
    })),
  };
}

/** sessionPlans.artistBoard for practice: nothing is waiting for a deposit. */
export function practiceArtistBoard() {
  return { items: [] as never[] };
}
