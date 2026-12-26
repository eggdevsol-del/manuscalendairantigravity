/**
 * What deleting an account does, in the same words on every page that says it: the Privacy Policy,
 * /delete-account and "Your data and account". They describe erase() and KEPT_TABLES in
 * server/services/accountDeletion.ts: change them together.
 */
export const DELETION_REMOVES =
  "Deleting your account removes your name, email, phone, photo and other profile details from it, along with your sign-in, saved signature, alert settings, waitlist entries, favourites, blocks and aftercare check-ins.";
export const DELETION_REMOVES_BY_ROLE = [
  "For an artist, it also removes your public page, portfolio, bank and business details, your notes and tags about clients, and the requests clients sent you.",
  "For a supplier, it also closes your store and removes your contact details and store connection.",
];
export const DELETION_KEEPS = [
  "Bookings, payments, vouchers and refunds",
  "Orders, with the buyer’s name, contact details and delivery address",
  "Signed forms, health answers and signatures",
  "The tattoo procedure record, with the client’s name and date of birth",
  "Messages, and photos sent in them, because they are also the other person’s record",
  "Requests you sent to artists, without your name and contact details",
  "Notes and tags an artist wrote about you",
  "Reports about safety",
  "Copies of photo files you uploaded",
  "For suppliers, your business name, web address and tax numbers",
];
export const DELETION_WHY_KEPT =
  "We keep these for tax, licensing, safety and dispute reasons. Email us to ask for more to be removed. We will remove it unless we need to keep it.";
export const DELETION_SETTLE_FIRST = [
  "Upcoming sittings and booking requests",
  "Unpaid amounts, and payouts on their way",
  "Orders that are not finished",
  "A Pro or Studio plan",
  "Other members of a studio you own",
];
