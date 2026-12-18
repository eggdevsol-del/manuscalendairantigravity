/**
 * The one-screen tattoo request: its choices, the draft kept per artist while the page is open, the checks
 * before sending, and the exact inputs of the two procedures it sends to. Pure: no React.
 *
 * Signed out, a request goes to funnel.submitPublicBooking (server/routers/funnel.ts). That procedure
 * never reads or links an existing account: it only stores what was typed, and the person claims the
 * request afterwards from the link emailed to them. Signed in, it goes to consultations.create for the
 * account itself.
 */
import { isAdult, parseDateOfBirth, UNDERAGE_MESSAGE } from "@shared/age";
import { OPENING_GONE, REQUESTS_PAUSED } from "@shared/publicOpenings";
import { dayKeyOf, dayLabel, timeLabel } from "../scheduling";

export { OPENING_GONE, REQUESTS_PAUSED };

/**
 * Photos a request can carry, and the largest file. Up to 10 in all, counted across inspiration (a piece
 * of the artist's own work counts as one) and photos of where it goes, which the artist sees as their
 * own "Placement Photos" grid. The server holds the same cap (requestPhotos.ts).
 */
export const MAX_PHOTOS = 10;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
/** The shortest idea the server accepts (funnel.ts: description min 10). */
export const MIN_IDEA = 10;
export const MAX_IDEA = 2000;

/** Sizes as chips: the value is what the artist reads, the sub line is the guide under the chip. */
export const SIZES = [
  { value: "Tiny (under 5 cm)", label: "Tiny", sub: "under 5 cm" },
  { value: "Small (5-10 cm)", label: "Small", sub: "5-10 cm" },
  { value: "Medium (10-20 cm)", label: "Medium", sub: "10-20 cm" },
  { value: "Large (20-30 cm)", label: "Large", sub: "20-30 cm" },
  { value: "Half sleeve", label: "Half sleeve", sub: "upper or lower" },
  { value: "Full sleeve", label: "Full sleeve", sub: "shoulder to wrist" },
] as const;
export const WHEN = [
  "As soon as possible",
  "Within a month",
  "1-3 months",
  "Flexible",
] as const;
export const NOT_SURE = "Not sure yet";
export const STYLES = [
  NOT_SURE,
  "Fine line",
  "Botanical",
  "Blackwork",
  "Black & grey",
  "Dotwork",
  "Geometric",
  "Script",
  "Minimalist",
  "Traditional",
  "Neo-traditional",
  "Japanese",
  "Realism",
  "Watercolour",
  "Illustrative",
] as const;
export const PLACEMENTS = [
  "Forearm",
  "Upper arm",
  "Shoulder",
  "Hand",
  "Chest",
  "Back",
  "Ribs",
  "Hip",
  "Thigh",
  "Calf",
  "Ankle",
  "Neck",
] as const;

/** A photo on the request: a file the person chose (sent at Send) or a piece of the artist's own work. */
export type RequestPhoto =
  | { key: string; kind: "file"; file: File; url?: string; where?: boolean }
  | { key: string; kind: "work"; url: string; alt: string };

/** A photo of where on the body it goes, rather than inspiration. */
export const isPlacement = (p: RequestPhoto) => p.kind === "file" && !!p.where;
export function photoCounts(photos: readonly RequestPhoto[]): {
  ideas: number;
  where: number;
} {
  const where = photos.filter(isPlacement).length;
  return { ideas: photos.length - where, where };
}

export interface RequestDraft {
  /** One id per request, so sending again after a failure never makes a second one (funnel.ts). */
  requestId: string;
  idea: string;
  photos: RequestPhoto[];
  size: string;
  when: string;
  styles: string[];
  placement: string;
  /** A service the artist lists, or empty for "Help me choose". */
  service: string;
  /**
   * One of the artist's openings for that service, as an ISO instant, or empty for any time. A
   * preferred time only: it holds nothing, and the server checks it is still open when it is sent.
   */
  start: string;
  name: string;
  email: string;
  phone: string;
  /** Date of birth in three boxes, digits only. */
  day: string;
  month: string;
  year: string;
  terms: boolean;
}

function newRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
    return crypto.randomUUID();
  // a v4 UUID from Math.random, for an old browser without randomUUID: it only has to be unique
  return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c =>
    (Number(c) ^ ((Math.random() * 16) >> (Number(c) / 4))).toString(16)
  );
}

export function blankDraft(): RequestDraft {
  return {
    requestId: newRequestId(),
    idea: "",
    photos: [],
    size: SIZES[2].value,
    when: "Flexible",
    styles: [NOT_SURE],
    placement: "",
    service: "",
    start: "",
    name: "",
    email: "",
    phone: "",
    day: "",
    month: "",
    year: "",
    terms: false,
  };
}

/* ---------------------------------------------------------------- the draft, per artist
   Kept in memory only, for as long as the page is open: closing the sheet keeps what was typed, a
   reload forgets it, and nothing personal is written to storage. */
const drafts = new Map<string, RequestDraft>();
export function readDraft(slug: string): RequestDraft {
  return drafts.get(slug) ?? blankDraft();
}
export function keepDraft(slug: string, draft: RequestDraft): void {
  drafts.set(slug, draft);
}
export function dropDraft(slug: string): void {
  drafts.delete(slug);
}

/** Tapping "Not sure yet" clears the rest; tapping a style clears "Not sure yet"; none left means not sure. */
export function nextStyles(
  current: readonly string[],
  tapped: string
): string[] {
  if (tapped === NOT_SURE) return [NOT_SURE];
  const on = current.includes(tapped)
    ? current.filter(s => s !== tapped)
    : [...current.filter(s => s !== NOT_SURE), tapped];
  const rest = on.filter(s => s !== NOT_SURE);
  return rest.length ? rest : [NOT_SURE];
}

/* ---------------------------------------------------------------- the person */
/** One name field, split on the last space: the server needs a first and a last name. */
export function splitName(
  name: string
): { firstName: string; lastName: string } | null {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  const lastName = words[words.length - 1];
  const firstName = words.slice(0, -1).join(" ");
  if (firstName.length > 100 || lastName.length > 100) return null;
  return { firstName, lastName };
}
export function validEmail(email: string): boolean {
  const v = email.trim();
  return v.length <= 320 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(v);
}
/** The phone as the server keeps it: spaces, brackets, dots and dashes taken out (funnel.ts). */
export function cleanPhone(phone: string): string {
  return phone.trim().replace(/[()\s.-]/g, "");
}
export function validPhone(phone: string): boolean {
  const v = cleanPhone(phone);
  return v.length <= 20 && /^\+?\d{8,}$/.test(v);
}
/** The phone is optional: it is wrong only when something was typed and it is not a number. */
export function phoneOk(phone: string): boolean {
  return !cleanPhone(phone) || validPhone(phone);
}

/** The three boxes as YYYY-MM-DD, or "" while any is unfinished. */
export function dobText(
  d: Pick<RequestDraft, "day" | "month" | "year">
): string {
  if (!d.day || !d.month || d.year.length !== 4) return "";
  return `${d.year}-${d.month.padStart(2, "0")}-${d.day.padStart(2, "0")}`;
}
export type DobState =
  | { tone: null; text: string; ok: false }
  | { tone: "bad"; text: string; ok: false }
  | { tone: "good"; text: string; ok: true };
export function dobState(
  d: Pick<RequestDraft, "day" | "month" | "year">,
  today: Date = new Date()
): DobState {
  const text = dobText(d);
  if (!text)
    return {
      tone: null,
      ok: false,
      text:
        d.day || d.month || d.year
          ? "Day, month and year"
          : "Tattoo bookings are for people aged 18 or over.",
    };
  if (!parseDateOfBirth(text))
    return { tone: "bad", ok: false, text: "That date does not look right" };
  if (!isAdult(text, today))
    return { tone: "bad", ok: false, text: UNDERAGE_MESSAGE };
  return { tone: "good", ok: true, text: "18 or over, thank you" };
}

/**
 * Typing into a date box: digits only, a single digit that cannot start a two-digit value is padded,
 * and a second digit that makes an impossible day (over 31, or 00) or month (over 12, or 00) is not
 * taken, so focus never moves on from a box that is already wrong.
 */
export function dobInput(part: "day" | "month" | "year", raw: string): string {
  const max = part === "year" ? 4 : 2;
  let v = raw.replace(/\D/g, "").slice(0, max);
  if (part !== "year" && v.length === 2) {
    const top = part === "day" ? 31 : 12;
    if (Number(v) > top || Number(v) === 0) v = v.slice(0, 1);
  }
  if (part === "day" && v.length === 1 && Number(v) > 3) v = "0" + v;
  if (part === "month" && v.length === 1 && Number(v) > 1) v = "0" + v;
  return v;
}

/* ---------------------------------------------------------------- what is still missing */
export type Missing = "idea" | "name" | "email" | "phone" | "dob" | "terms";
const WORDS: Record<Missing, string> = {
  idea: "your idea",
  name: "name",
  email: "email",
  phone: "phone number",
  dob: "date of birth",
  terms: "terms",
};
const ONE: Record<Missing, string> = {
  idea: "Describe your idea in a sentence",
  name: "Add your first and last name",
  email: "Add an email for your artist to reply to",
  phone: "That phone number looks too short",
  dob: "Add your date of birth",
  terms: "Tick the terms to send",
};

/**
 * What is still needed before Send. Signed in, only the idea, plus a date of birth when the account has
 * none yet (`needsDob`): the 18+ rule holds for every request.
 */
export function missing(
  d: RequestDraft,
  signedIn: boolean,
  today: Date = new Date(),
  needsDob = false
): Missing[] {
  const left: Missing[] = [];
  if (d.idea.trim().length < MIN_IDEA) left.push("idea");
  if (signedIn) {
    if (needsDob && !dobState(d, today).ok) left.push("dob");
    return left;
  }
  if (!splitName(d.name)) left.push("name");
  if (!validEmail(d.email)) left.push("email");
  // optional: only a number typed wrong holds the request back
  if (!phoneOk(d.phone)) left.push("phone");
  if (!dobState(d, today).ok) left.push("dob");
  if (!d.terms) left.push("terms");
  return left;
}

/** The one line above Send: what is left, in words, or that it is ready. */
export function sendHint(
  d: RequestDraft,
  left: Missing[],
  today: Date = new Date()
): string {
  if (!left.length) return "Ready to send. There is no payment now.";
  if (left.length > 1)
    return `${left.length} things left: ${left.map(k => WORDS[k]).join(", ")}`;
  const only = left[0];
  if (only === "idea") {
    const n = d.idea.trim().length;
    const more = MIN_IDEA - n;
    return n
      ? `Add ${more} more character${more === 1 ? "" : "s"} to your idea`
      : ONE.idea;
  }
  if (only === "email" && d.email.trim())
    return "That email does not look right";
  if (only === "dob") {
    const s = dobState(d, today);
    if (s.tone === "bad") return s.text;
  }
  return ONE[only];
}

/* ---------------------------------------------------------------- what is sent */
function ideaWithService(d: RequestDraft): string {
  return [d.idea.trim(), d.service && "Requested service: " + d.service]
    .filter(Boolean)
    .join("\n");
}

/** The input of funnel.submitPublicBooking, exactly as its schema reads it. */
export function publicInput(
  d: RequestDraft,
  o: { slug: string; referenceUrls: string[]; placementUrls?: string[] }
) {
  const name = splitName(d.name);
  if (!name) throw new Error(ONE.name);
  return {
    artistSlug: o.slug,
    requestId: d.requestId,
    firstName: name.firstName,
    lastName: name.lastName,
    email: d.email.trim().toLowerCase(),
    // left out unless a whole number was typed: the server stores none
    ...(validPhone(d.phone) ? { phone: cleanPhone(d.phone) } : {}),
    birthdate: dobText(d),
    acceptedTerms: d.terms,
    description: ideaWithService(d),
    styles: d.styles.length ? d.styles : [NOT_SURE],
    placement: d.placement || undefined,
    size: d.size || undefined,
    timeframe: d.when || undefined,
    referenceUrls: o.referenceUrls,
    placementUrls: o.placementUrls?.length ? o.placementUrls : undefined,
    // a picked time goes with the service that decides its length, or not at all
    ...(d.start && d.service
      ? { requestedStart: d.start, requestedService: d.service }
      : {}),
  };
}

/* ---------------------------------------------------------------- picking a time */
export interface OpeningDay {
  /** The day on the artist's clock, YYYY-MM-DD. */
  key: string;
  /** "Tomorrow" or "Tue 2 Mar". */
  label: string;
  starts: { value: string; label: string }[];
}

/** The openings the server sent (booking.publicOpenings starts), as days on the artist's clock. */
export function openingDays(
  starts: readonly string[],
  timeZone: string,
  now: Date = new Date()
): OpeningDay[] {
  const days: OpeningDay[] = [];
  for (const value of starts) {
    const at = Date.parse(value);
    if (!Number.isFinite(at)) continue;
    const key = dayKeyOf(at, timeZone);
    let day = days[days.length - 1];
    if (!day || day.key !== key) {
      day = { key, label: dayLabel(at, timeZone, +now), starts: [] };
      days.push(day);
    }
    day.starts.push({ value, label: timeLabel(at, timeZone) });
  }
  return days;
}

/** A picked time in words, for the fold's summary: "Tue 2 Mar, 9:00 am". */
export function openingLabel(
  value: string,
  timeZone: string,
  now: Date = new Date()
): string {
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return "";
  const day = dayLabel(at, timeZone, +now);
  return `${day}${/^(Today|Tomorrow)$/.test(day) ? " " : ", "}${timeLabel(at, timeZone)}`;
}

/** "Brisbane time", from the artist's zone, for a line that says which clock the times are on. */
export function zoneWords(timeZone: string): string {
  const city = timeZone.split("/").pop()?.replace(/_/g, " ") || timeZone;
  return `${city} time`;
}

/**
 * The input of consultations.create. The server writes the style, placement, size, timeframe and
 * requested service lines into the description itself (so the idea alone fits its 2000, as the box does), and sends the photos to the thread as their own grids (inspiration and
 * where it goes, as the public form does). The date of birth goes only when the account has none yet
 * (`needsDob`), and the server keeps it there.
 */
export function consultationInput(
  d: RequestDraft,
  o: {
    artistId: string;
    senderName?: string | null;
    referenceUrls: string[];
    placementUrls?: string[];
    needsDob?: boolean;
  }
) {
  const birthdate = o.needsDob ? dobText(d) : "";
  return {
    requestId: d.requestId,
    artistId: o.artistId,
    subject: "Booking request from " + (o.senderName || "Client"),
    // The idea alone, so it fits the server's 2000 as the box does; the server adds the service line.
    description: d.idea.trim(),
    service: d.service || undefined,
    placement: d.placement || undefined,
    style: (d.styles.length ? d.styles : [NOT_SURE]).join(", "),
    size: d.size || undefined,
    timeframe: d.when || undefined,
    acceptedTerms: true,
    referenceUrls: o.referenceUrls,
    placementUrls: o.placementUrls?.length ? o.placementUrls : undefined,
    ...(birthdate ? { birthdate } : {}),
  };
}

/** Whether a signed-in account still needs a date of birth before it can send a request. */
export function accountNeedsDob(
  user: { birthday?: string | Date | null } | null | undefined
): boolean {
  if (!user) return false;
  const b = user.birthday;
  if (b instanceof Date) return Number.isNaN(b.getTime());
  return !parseDateOfBirth(typeof b === "string" ? b.slice(0, 10) : "");
}

/** A picked file that can go on the request, or why not. */
export function photoProblem(file: File): string | null {
  if (!file.type.startsWith("image/")) return "Choose photos only.";
  if (file.size > MAX_PHOTO_BYTES)
    return "Choose photos smaller than 10 MB each.";
  return null;
}

/** The short label of a size value, for the postcard: "Medium". */
export function sizeLabel(value: string): string {
  return SIZES.find(s => s.value === value)?.label ?? value;
}
