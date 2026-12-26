/**
 * Link names (an artist's public slug: tattoi.app/<slug>, /book/<slug>, /start/<slug>).
 *
 * The rules are checked only when a link name changes: a name saved before these rules existed stays
 * valid until its artist changes it.
 */

/**
 * First path segments the app itself serves. Any path starting with one of these is an app route, not
 * an artist's page (client/src/App.tsx CatchAllRoute reads this list).
 */
export const APP_ROUTE_SEGMENTS: ReadonlySet<string> = new Set([
  "artist-setup",
  "practice",
  "business",
  "products",
  "artist-events",
  "store-orders",
  "supplies",
  "money",
  "artist-profile",
  "calendar",
  "conversations",
  "chat",
  "dashboard",
  "settings",
  "account-settings",
  "work-hours",
  "clients",
  "bank-payouts",
  "payout-history",
  "notifications-management",
  "subscriptions",
  "lead",
  "admin",
  "profile",
  "merchant",
  "discover",
  "complete-profile",
  "bookings",
  "purchases",
  "studio",
  "waitlist",
  "projects",
  "supply-orders",
  "home",
  "today",
  "shopfront",
  "onboarding",
  "offers",
  "privacy",
  "terms",
]);

/**
 * Names no artist can take: every app route, the public pages that sit beside artist pages, and the
 * sign-in pages. An artist holding one of these would have a page that opens something else.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  ...APP_ROUTE_SEGMENTS,
  "book",
  "start",
  "studio",
  "pay",
  "deposit",
  "balance",
  "shop",
  "events",
  "api",
  "login",
  "logout",
  "signup",
  "dev",
  "auth",
  "set-password",
  "forgot-password",
  "claim",
  "order",
  "delete-account",
  "assets",
]);

export const SLUG_MIN = 3;
export const SLUG_MAX = 50;

/** 3 to 50 lower-case letters, numbers and single hyphens, starting and ending with a letter or number. */
const SLUG_FORMAT = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/;

/** A link name as it is stored and looked up: trimmed and lower case. */
export function normalisePublicSlug(value: string): string {
  return value.trim().toLowerCase();
}

export type SlugProblem = "format" | "reserved";

/** Why a (normalised) link name cannot be taken, or null when it can. */
export function slugProblem(slug: string): SlugProblem | null {
  if (!SLUG_FORMAT.test(slug) || slug.includes("--")) return "format";
  if (RESERVED_SLUGS.has(slug)) return "reserved";
  return null;
}

export type SlugReason = "own" | "taken" | "reserved" | "format";

/** What checkSlugAvailability answers. `reason` is absent when the name is simply free. */
export interface SlugStatus {
  available: boolean;
  reason?: SlugReason;
}

/** The words the booking page settings show for each answer. */
export const SLUG_REASON_WORDS: Record<SlugReason, string> = {
  own: "This is your link",
  taken: "Someone already has this link name",
  reserved: "This name is kept for a Tattoi page. Try another",
  format:
    "Use 3 to 50 letters, numbers and single hyphens, starting and ending with a letter or number",
};

/** The refusal when another artist took the name between the check and the change. */
export const SLUG_RACE_MESSAGE =
  "Someone just took that link name. Try another.";
