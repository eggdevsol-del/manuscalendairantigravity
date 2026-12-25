/** Guided actions on the real artist UI. External confirmations are the only simulated controls. */
export type PracticeTourStep = {
  title: string;
  body: string;
  target?: string;
  mutation?: string;
  simulation?:
    | "deposit"
    | "forms"
    | "balance"
    | "approve"
    | "decline"
    | "reference"
    | "offer";
  review?: boolean;
  route?: string;
};
const action = (
  title: string,
  target: string,
  body: string,
  mutation?: string
): PracticeTourStep => ({ title, target, body, mutation });
const review = (
  title: string,
  target: string,
  body: string,
  route?: string
): PracticeTourStep => ({ title, target, body, route, review: true });
const simulate = (
  title: string,
  simulation: PracticeTourStep["simulation"],
  body: string
): PracticeTourStep => ({ title, simulation, body });
const openTools = action(
  "Open the conversation tools",
  "^Conversation tools$",
  "Open the tools to book Alex in or create a promotion."
);
/** A suggested free time: "Tomorrow9:00 am" in the Quote sheet, "Mon 21 Dec, 9:00 am" when moving. */
const FREE_TIME =
  "^(Today|Tomorrow|(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \\d{1,2} [a-z]{3}),? ?\\d{1,2}:\\d{2} [ap]m$";
const wizard = (project = false): PracticeTourStep[] => [
  openTools,
  action(
    "Book from this conversation",
    "^Book in$",
    "Tap Book in. A quote for Alex opens, linked to this design discussion."
  ),
  action(
    "Choose your saved service",
    project ? "^Sleeve project" : "^Full-day tattoo",
    project
      ? "Tap Sleeve project under Service. Its length, number of sittings and price fill in the quote."
      : "Tap Full-day tattoo under Service. Its length and price fill in the quote."
  ),
  ...(project
    ? [
        action(
          "Change how often Alex comes in",
          "^Change rhythm$",
          "Under Sittings, tap Change rhythm to choose how far apart the sittings are."
        ),
        action(
          "Choose weekly sittings",
          "^Weekly$",
          "Tap Weekly. The quote finds a free time a week apart for every sitting, inside your working hours and around your bookings."
        ),
      ]
    : [
        action(
          "Choose a free time",
          FREE_TIME,
          "Under When, tap one of the suggested free times. They fit your working hours and skip today, which is already booked. Other day lets you pick any day."
        ),
      ]),
  review(
    "Check what Alex will see",
    "^What .+ will see$",
    "The preview shows the dates, price and deposit Alex will get. Drag the Price and Deposit bars to change them for this quote."
  ),
  action(
    "Send the quote",
    "^Slide to send",
    "Slide the bar at the bottom all the way across to send the quote to Alex. The dates are not held until Alex pays the deposit.",
    "sessionPlans.create"
  ),
  simulate(
    "Alex accepts and pays the deposit",
    "deposit",
    "Alex accepts the quote and pays the deposit to confirm the booking."
  ),
  review(
    "See the confirmed booking",
    "Booking|Full-day|Sleeve|Alex",
    "Open Calendar or the project to see the same confirmed sitting and payment values.",
    "/calendar"
  ),
];
const offerBooking: PracticeTourStep[] = [
  simulate(
    "Alex asks to use the offer",
    "offer",
    "Alex chooses to use the offer. Gift cards become available to use after purchase."
  ),
  action(
    "Book using the offer",
    "^Book with this offer$",
    "Tap Book with this offer on the pinned offer card. A quote opens with the offer already applied."
  ),
  action(
    "Choose an eligible service",
    "^Full-day tattoo",
    "Tap Full-day tattoo under Service. The suggested times only include dates the offer covers."
  ),
  review(
    "Check the discounted quote",
    "^What .+ will see$",
    "The preview shows the dates, the offer taken off the price, and the deposit Alex pays."
  ),
  action(
    "Send the offer booking",
    "^Slide to send",
    "Slide the bar all the way across to send it. The offer is only used once Alex pays the deposit.",
    "sessionPlans.create"
  ),
  simulate(
    "Alex pays the deposit",
    "deposit",
    "The same booking, offer and payment records update across the app."
  ),
  review(
    "Review the confirmed offer booking",
    "Alex|Full-day|Booking",
    "Check the calendar and project.",
    "/calendar"
  ),
];
const promo = (fill = false, voucher = false): PracticeTourStep[] =>
  fill
    ? [
        action(
          "Open your offers",
          "^Offers and vouchers",
          "On Business, tap Offers and vouchers."
        ),
        action(
          "Create a promotion",
          "^Create promotion$",
          "Open the normal campaign editor."
        ),
        review(
          "Set the calendar offer terms",
          "^Name$",
          "Enter a name, value, eligible months and short book-by expiry in the form."
        ),
        action(
          "Save the promotion",
          "^Save promotion$",
          "Only the successful save completes this step.",
          "offers.save"
        ),
        action(
          "Choose the audience",
          "^Choose audience$",
          "Open the recipient picker."
        ),
        review(
          "Set filters and recipients",
          "^Audience$",
          "Select Match filters, then choose presets, birthday months or cities. Or manually select several clients."
        ),
        action(
          "Issue the offers",
          "^Add offers",
          "Check recipients and notification choices before using the send action.",
          "offers.issue"
        ),
        review(
          "Open Alex’s conversation",
          "Conversation tools|Alex",
          "Return to the message thread to continue the offer booking.",
          "/chat/1"
        ),
        ...offerBooking,
      ]
    : [
        openTools,
        action(
          "Create an offer for Alex",
          "^Create promo$",
          "Open the client-specific promotion flow."
        ),
        action(
          voucher ? "Choose a gift card" : "Choose a discount",
          voucher ? "^Sell a gift card" : "^Offer a discount",
          "Choose the offer type, using the same flow as a live client."
        ),
        review(
          "Edit the offer details",
          "Card title",
          "Set the value, card title, expiry and eligibility for Alex’s offer."
        ),
        action(
          "Preview the card",
          "^Preview$",
          "The form validates your terms before opening the review screen."
        ),
        action(
          "Send to Alex",
          "^Send to client$",
          "Both campaign save and issue must succeed. A failure keeps the form available for correction.",
          "offers.issue"
        ),
        action(
          "Return to the conversation",
          "^Done$",
          "Review the message thread and offer card."
        ),
        ...offerBooking,
      ];
export const PRACTICE_TOURS: Record<
  string,
  { route: string; steps: PracticeTourStep[] }
> = {
  enquiry: {
    route: "/conversations",
    steps: [
      action(
        "Open Alex’s conversation",
        "^Alex Taylor",
        "Alex has sent a booking request. Open the conversation to discuss the design."
      ),
      action(
        "Write your reply",
        "^Message$|^Write a message",
        "Type a reply using the message composer."
      ),
      action(
        "Reply to the booking request",
        "^Send message$",
        "Type a reply in the message composer asking about placement, size and style, then send it.",
        "messages.send"
      ),
      simulate(
        "Alex shares a reference",
        "reference",
        "Alex’s reference appears in Messages and Design & references."
      ),
      ...wizard(),
    ],
  },
  project: { route: "/chat/1", steps: wizard(true) },
  messages: {
    route: "/chat/1",
    steps: [
      action(
        "Write your reply",
        "^Message$|^Write a message",
        "Type a reply in the message composer."
      ),
      action(
        "Send Alex a message",
        "^Send message$",
        "Use the composer. Try text and a reference image.",
        "messages.send"
      ),
      review(
        "Review the conversation context",
        "Design brief|Client information|Conversation tools",
        "Review the brief, references and client history using the thread controls."
      ),
      openTools,
    ],
  },
  session: {
    route: "/projects/1?session=1",
    steps: [
      review(
        "Prepare for the full-day sitting",
        "^Alex Taylor$",
        "The sitting shows Alex’s design, the time, whether the deposit and forms are done, and how much is paid and still to come."
      ),
      simulate(
        "Alex completes the forms",
        "forms",
        "Alex’s signed forms are available in the client record."
      ),
      action(
        "Mark Alex as arrived",
        "^Arrived$|has arrived$",
        "When Alex is in the chair, tap Arrived. It shows on the sitting shortly before the start time.",
        "appointments.update"
      ),
      action(
        "Finish and request the balance",
        "^Slide to finish",
        "Slide Finish all the way across. It finishes the sitting and sends Alex a request for what is left to pay.",
        "dashboard.requestPayment|appointments.update"
      ),
      simulate(
        "Alex pays the final balance",
        "balance",
        "The payment updates the sitting, project and earnings together."
      ),
      review(
        "Check the completed sitting",
        "completed|Payments|balance",
        "Review the project and payment records."
      ),
    ],
  },
  reschedule: {
    route: "/projects/1?session=1",
    steps: [
      action(
        "Move this sitting",
        "^Move .*sitting$",
        "Tap Move on the sitting to see your next free times."
      ),
      action(
        "Choose a new free time",
        FREE_TIME,
        "Tap one of the free times. Other day opens your calendar, and Type a time lets you pick a time outside your hours."
      ),
      action(
        "Move the sitting",
        "^Slide to move",
        "Slide the bar all the way across. Alex is told in your thread, and payments stay linked to the sitting.",
        "appointments.reschedule"
      ),
      review(
        "Review the changed sitting",
        "Rescheduled|sitting|Alex",
        "See the updated date in the calendar and project.",
        "/calendar"
      ),
    ],
  },
  "promo-reschedule": {
    route: "/projects/1?session=1",
    steps: [
      action(
        "Move a promotional sitting",
        "^Move .*sitting$",
        "Tap Move on the sitting to see your free times."
      ),
      action(
        "Pick a day outside the promotion",
        "^Other day$",
        "Tap Other day and choose a day next month, outside the dates the promotion covers."
      ),
      action(
        "Send the change for approval",
        "^Slide to (move|send)",
        "Slide to move. Because the new day is outside the promotion, the sheet then shows the new price. Leave Keep the promotion off and slide again to send Alex the new price to approve.",
        "appointments.reschedule"
      ),
      simulate(
        "Alex approves revised terms",
        "approve",
        "The original sitting stays booked until Alex accepts the revised terms."
      ),
      review(
        "Review updated records",
        "sitting|Payments|balance",
        "Check the project’s date and payment totals."
      ),
    ],
  },
  promotion: { route: "/chat/1", steps: promo() },
  "calendar-fill": { route: "/business", steps: promo(true) },
  voucher: { route: "/chat/1", steps: promo(false, true) },
  today: {
    route: "/dashboard",
    steps: [
      review(
        "Your day on Home",
        "Needs you",
        "See what needs you, booked work and upcoming sittings."
      ),
      action(
        "Open your messages",
        "^Messages",
        "Tap Messages on Home to see who is waiting for a reply."
      ),
      action("Act on a follow-up", "^Alex Taylor", "Open Alex’s conversation."),
      action(
        "Send the follow-up",
        "^Send message$",
        "Edit and send the message.",
        "messages.send"
      ),
      review(
        "Review your week",
        "^Calendar|8 weeks ahead",
        "Check upcoming work on your calendar and what is booked ahead.",
        "/dashboard"
      ),
    ],
  },
  clients: {
    route: "/clients",
    steps: [
      action(
        "Open Alex’s card",
        "^Alex Taylor",
        "Open their card: who they are, what they have paid and their next sitting."
      ),
      review(
        "Review their card",
        "^Notes$|Next sitting",
        "Notes sit under their next sitting. Only you see them."
      ),
      action(
        "Open their sittings",
        "^Sittings",
        "Open the Sittings section for their bookings. Forms opens the same way."
      ),
      action(
        "Save a private note",
        "^Add note$",
        "Write a note, then use Add note.",
        "clientProfile.addClientNote"
      ),
    ],
  },
  availability: {
    route: "/work-hours",
    steps: [
      review(
        "Review your working week",
        "^Monday",
        "Each day shows when you open, close and take breaks. Everything here saves as you touch it, so there is no save button."
      ),
      action(
        "Change what a day is for",
        "^Saturday, ",
        "Tap the word under Saturday to change it. The new hours are saved straight away.",
        "artistSettings.upsert"
      ),
      action(
        "Add a service",
        "^Add a service$",
        "Under Services, tap Add a service."
      ),
      action(
        "Save the service",
        "^Add service$",
        "Give it a name, a length and a price, then tap Add service. You can choose it in your next quote.",
        "artistSettings.upsert"
      ),
    ],
  },
  waitlist: {
    route: "/waitlist",
    steps: [
      review(
        "Review the waitlist",
        "Alex|Sam|Waitlist",
        "Inspect the interested clients."
      ),
      action("Offer a time", "^Offer a time$", "Open the time-offer form."),
      review(
        "Set the sitting and offer expiry",
        "Offer date and time",
        "Edit the appointment time, estimate, deposit and expiry fields."
      ),
      action(
        "Send the offer",
        "^Send offer$",
        "The successful offer action saves the offered time on the waitlist.",
        "waitlist.offer"
      ),
    ],
  },
  forms: {
    route: "/settings?section=regulation",
    steps: [
      action(
        "Open your medical template",
        "^Medical$",
        "Use the form-management tabs."
      ),
      review(
        "Review the template wording",
        "Medical template",
        "Edit medical wording using the form."
      ),
      action(
        "Save the template",
        "^Save template$",
        "The save updates future forms only.",
        "forms.updateTemplates"
      ),
      simulate(
        "Alex signs the issued forms",
        "forms",
        "The client signature becomes visible in the project record."
      ),
      {
        title: "Open Alex’s card",
        target: "^Alex Taylor",
        body: "Signed forms are kept with each client. Tap Alex to open their card.",
        route: "/clients",
      },
      review(
        "Review signed forms",
        "^Forms",
        "Open Forms on the card to see what Alex has signed."
      ),
    ],
  },
  money: {
    route: "/money",
    steps: [
      review(
        "Review earnings",
        "Net|Income|earnings|Payments",
        "Track earnings and payments together, with links to each sitting."
      ),
      action(
        "Open payments",
        "Payments|Transactions|Income",
        "Inspect the transactions and project links."
      ),
      review(
        "Review a transaction",
        "Alex|Full-day|Deposit",
        "Check sitting, amount, fees and remaining balance in the financial view."
      ),
    ],
  },
  bank: {
    route: "/bank-payouts",
    steps: [
      action(
        "Set up payments",
        "^Set up payments$|^Review account details$",
        "Open payment setup to review your business, identity and bank details."
      ),
      action(
        "Complete verification",
        "^Complete verification$",
        "Complete verification to enable payments and payouts.",
        "artistSettings.submitStripeOnboarding"
      ),
      review(
        "Review payout readiness",
        "Payouts enabled|Payment account",
        "Check the connected-account status and payout controls."
      ),
    ],
  },
  profile: {
    route: "/artist-profile",
    steps: [
      review(
        "Edit your public profile",
        "Artist display name",
        "Use the display-name, website and visibility fields."
      ),
      action(
        "Save your public profile",
        "^Save public profile$",
        "The save updates your isolated profile.",
        "artistSettings.upsert"
      ),
      action(
        "Open your portfolio",
        "^Portfolio$",
        "Use the portfolio tab and its artwork."
      ),
      review(
        "Manage your portfolio",
        "Add to your portfolio|Add|Artwork",
        "Add artwork, arrange its order and remove images you no longer want to display."
      ),
    ],
  },
  imports: {
    route: "/settings?section=data-import",
    steps: [
      action(
        "Choose your client list",
        "^Choose client list$",
        "Open a client list to match its columns to your client records."
      ),
      review(
        "Review column mapping",
        "Name|Email",
        "Use the mapping controls and check each source column."
      ),
      action(
        "Review duplicates",
        "^Review matches & duplicates$",
        "The preview checks records.",
        "dataImport.preview"
      ),
      action(
        "Import ready rows",
        "^Import / retry",
        "Import the ready rows and review any records that need attention.",
        "dataImport.commit"
      ),
      review(
        "Check imported clients",
        "Casey|Clients|Search clients",
        "See the newly imported client in the client list.",
        "/clients"
      ),
    ],
  },
  supplies: {
    route: "/supplies",
    steps: [
      action(
        "Choose a supplier",
        "Studio Tattoo Supply|Practice|Demo",
        "Browse a supplier’s shelves."
      ),
      action(
        "Choose a product",
        "^Cartridge needles",
        "Tap Cartridge needles to open them and choose an option."
      ),
      action(
        "Add to your tray",
        "to your tray",
        "Set a quantity on the bar and add it."
      ),
      review(
        "Check your tray",
        "^Your tray$|Platform fee",
        "Each line, delivery and the platform fee before checkout."
      ),
      action(
        "Open checkout",
        "Slide to check out",
        "Slide to open the secure checkout with the final total.",
        "supplierOrders.createSupplierCheckout"
      ),
      review(
        "Review checkout",
        "Continue to secure checkout|Total due",
        "Review the server’s totals before paying. Nothing is charged until the payment step."
      ),
    ],
  },
  shopfront: {
    route: "/shopfront",
    steps: [
      action("Open products", "Products", "Use the artist shopfront controls."),
      action(
        "Create a product",
        "Add product|New product",
        "Open the product editor and use artwork."
      ),
      action(
        "Save the product",
        "Save|Create",
        "The mutation updates only the shopfront.",
        "storefront.createProduct"
      ),
      review(
        "Review shopfront visibility",
        "Publish|Unpublish|Product",
        "Use the publishing, event and order controls.",
        "/shopfront"
      ),
    ],
  },
  studio: {
    route: "/studio",
    steps: [
      review(
        "Name your studio",
        "Studio name",
        "Enter details in the studio-creation form."
      ),
      action(
        "Create the studio",
        "^Create studio$",
        "Create your studio to organise your team and shared workspace.",
        "studios.createStudio"
      ),
      review(
        "Review team actions",
        "Invite|Team|Members|Studio",
        "Explore the studio controls, permissions and billing."
      ),
    ],
  },
  settings: {
    route: "/settings",
    steps: [
      action(
        "Open your account settings",
        "Practice Artist.*@",
        "On the More settings card, tap your name."
      ),
      review(
        "Edit account details",
        "^Full name",
        "Update your name, contact details and location."
      ),
      action(
        "Save your changes",
        "Save",
        "Persist the account using the submit action.",
        "auth.updateProfile|artistSettings.upsert"
      ),
      review(
        "Explore the other settings",
        "Notifications|Travel|Plans|Subscription",
        "Use the preference, travel, notification and plan pages.",
        "/settings"
      ),
    ],
  },
};
