/** Universal fictional tutorial records. Never production IDs. */
import { BOOK_NOW_KEY } from "./publicServices";
import type { WallpaperId } from "./wallpapers";
export const PRACTICE_ARTIST = "practice-artist";
export const PRACTICE_CLIENT = "practice-client";
export const PRACTICE_CLIENTS = [
  {
    id: PRACTICE_CLIENT,
    name: "Alex Taylor",
    role: "client",
    city: "Brisbane",
    email: "alex@example.test",
    phone: "0400 000 000",
    birthday: "1990-10-15",
    bookings: 3,
    lifetimePaid: 300000,
    inactiveDays: 45,
    birthdayMonth: 10,
  },
  {
    id: "practice-sam",
    name: "Sam Chen",
    role: "client",
    city: "Sydney",
    email: "sam@example.test",
    bookings: 1,
    lifetimePaid: 50000,
    inactiveDays: 100,
    birthdayMonth: 1,
  },
  {
    id: "practice-jordan",
    name: "Jordan Reid",
    role: "client",
    city: "Auckland",
    email: "jordan@example.test",
    bookings: 5,
    lifetimePaid: 500000,
    inactiveDays: 10,
    birthdayMonth: 10,
  },
];
export const PRACTICE_SETTINGS = {
  artistId: PRACTICE_ARTIST,
  businessName: "Practice studio",
  businessAddress: "Brisbane (fictional)",
  subscriptionTier: "free",
  depositPercentage: 25,
  // the booking page takes requests; its openings stay hidden until the artist shows them
  funnelEnabled: 1,
  publicOpenings: 0,
  // quoted dates are not held, and no automatic reminder but the balance link, until switched on
  quoteHoldHours: null as number | null,
  remindQuote: 0,
  remindForms: 0,
  remindAftercare: 0,
  reminderHour: 7,
  sendAutomatedReminders: 1,
  // the studio address and supply-order emails stay off until switched on
  showStudioAddress: 0,
  emailSupplierOrders: 0,
  // each device keeps its own wallpaper until the artist picks one, and none is shown to clients
  wallpaper: null as WallpaperId | null,
  shareWallpaper: 0,
  // prices stay private and nothing is bookable without a quote until the artist turns it on
  services: JSON.stringify(
    [
      { name: "Full-day tattoo", duration: 480, price: 1000, sittings: 1 },
      { name: "Half-day tattoo", duration: 240, price: 600, sittings: 1 },
      { name: "Sleeve project", duration: 480, price: 1000, sittings: 6 },
    ].map(row => ({ ...row, showPrice: false, [BOOK_NOW_KEY]: false }))
  ),
  workSchedule: JSON.stringify(
    Object.fromEntries(
      [
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
        "sunday",
      ].map((day, i) => [
        day,
        {
          enabled: i < 5,
          startTime: "09:00",
          endTime: "17:00",
          type: "work",
          breaks: [],
        },
      ])
    )
  ),
};
export const PRACTICE_ARTIST_PROFILE = {
  id: PRACTICE_ARTIST,
  role: "artist",
  name: "Practice Artist",
  email: "artist@example.test",
  hasCompletedOnboarding: 1,
};
/**
 * The practice client's healing check-ins on a finished sitting, by healing day (aftercare.checkIns).
 * Only the days that have come by now are shown, each on its own day after the finish.
 */
export const PRACTICE_CHECK_INS: readonly {
  day: number;
  state: "good" | "red" | "worried";
  note: string | null;
}[] = [
  { day: 1, state: "good", note: null },
  {
    day: 2,
    state: "red",
    note: "A little red around the leaves this morning.",
  },
  { day: 4, state: "good", note: "Settling down. The film came off cleanly." },
];
