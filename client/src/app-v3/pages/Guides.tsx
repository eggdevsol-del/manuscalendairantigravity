import { MIN_PLATFORM_FEE_CENTS, PAYMENT_TIERS } from "@shared/fees";
import { TOUR_CATALOGUE } from "@/components/tooltip-tour/tourCatalogue";
import { useState } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { isNativeApp } from "@/lib/platform";
import { useTooltipTour } from "@/components/tooltip-tour";
import {
  Action,
  Row,
  Screen,
  SearchField,
  Section,
  Status,
} from "../design/primitives";

type Guide = { id: string; title: string; route: string; steps: string[] };
const artistGuides: Guide[] = [
  {
    id: "today",
    title: "Run your day",
    route: "/dashboard",
    steps: [
      "Home brings your appointments and outstanding work together. Open an appointment to see the client and next action.",
      "Check consent, the deposit and the client’s arrival before starting. Finish the session from its booking workspace when the work is done.",
    ],
  },
  {
    id: "booking",
    title: "Plan a booking",
    route: "/calendar",
    steps: [
      "Choose New booking, select a client and choose the service. Service duration and session count come from Working hours & services.",
      "Review each date and time. Availability suggestions respect working hours and breaks; check the final dates before sending.",
      "Review the estimate and deposit, then send the plan. The client accepts and pays the deposit to confirm the dates.",
    ],
  },
  {
    id: "inbox",
    title: "Turn an enquiry into a booking",
    route: "/conversations",
    steps: [
      "Open a client’s conversation to read their idea and references. Keep the discussion with the booking so you don’t need to find it elsewhere.",
      "Use the booking action when you’re ready to propose dates. Sending a message and sending a booking plan are separate actions.",
    ],
  },
  {
    id: "clients",
    title: "Keep client details together",
    route: "/clients",
    steps: [
      "Search for a client or add an existing client. Open their record to see appointments, forms and your notes.",
      "Use notes for information you need at the next session. Read the booking’s forms before the appointment and open Messages for the conversation.",
    ],
  },
  {
    id: "hours",
    title: "Set working hours and services",
    route: "/work-hours",
    steps: [
      "Enable the days you take appointments and set start and finish times. Add breaks inside the working day.",
      "Design and personal days are excluded from tattoo availability. Set each service’s price, duration and number of sittings, then save.",
    ],
  },
  {
    id: "link",
    title: "Share your booking link",
    route: "/settings?section=booking-link",
    steps: [
      "Choose your public link name and save it. Only the saved link is offered for copying and sharing.",
      "Clients send their idea from your public page before creating a password. They can then follow the conversation and booking in their account.",
    ],
  },
  {
    id: "money",
    title: "Track payments and refunds",
    route: "/money",
    steps: [
      "Compare recorded earnings with the available and pending Stripe balance. A pending payment is not yet a bank payout.",
      "Open Payment history to review a refund. The preview includes the remaining original charge and every session paid together. Check it carefully before confirming.",
    ],
  },
  {
    id: "bank",
    title: "Set up bank payouts",
    route: "/bank-payouts",
    steps: [
      "Complete Stripe’s identity and bank setup. Returning from the form does not itself mean verification is finished.",
      "Check the payout status here. Once available, choose a daily, weekly or monthly schedule and save it.",
    ],
  },
  {
    id: "forms",
    title: "Manage forms and consent",
    route: "/settings?section=regulation",
    steps: [
      "Review the medical and consent templates used for newly generated forms. Save each edited template separately.",
      "Changes do not rewrite already issued forms. Signed forms belong with the client and booking; completed procedure records can be searched here.",
    ],
  },
  {
    id: "waitlist",
    title: "Fill a cancellation",
    route: "/waitlist",
    steps: [
      "Clients opt into your waitlist from their booking workspace. Select a waiting client to offer a time.",
      "Set the date, duration, estimate, deposit and expiry. The slot becomes confirmed after the client accepts and pays.",
    ],
  },
  {
    id: "studio",
    title: "Work as a studio",
    route: "/studio",
    steps: [
      "Use Schedule to see active team members’ appointments. Open your own booking to manage it; other artists’ appointment details are read-only.",
      "Owners and managers can invite team members when studio billing is active. Team shows pending invitations and active members.",
      "Billing shows the studio’s subscription. Review it before subscribing; the shared team schedule is separate from chair rental or commission accounting.",
    ],
  },
  {
    id: "travel",
    title: "Plan a guest spot",
    route: "/settings?section=travel",
    steps: [
      "Add the destination and travel dates, then save the trip.",
      "Use nearby clients to find existing clients in the matching city or country. Saving a trip does not change working hours or send messages; arrange those separately.",
    ],
  },
  {
    id: "import",
    title: "Import existing client records",
    route: "/settings?section=data-import",
    steps: [
      "Choose a CSV and match its columns. For appointment imports, map service names only where they match your actual services.",
      "Preview the import and review duplicates or conflicts. Import ready rows, then check any failed rows before retrying.",
    ],
  },
  {
    id: "instagram",
    title: "Import Instagram work",
    route: "/settings?section=instagram",
    steps: [
      "Enter your public account name and check the account before starting. This lookup does not verify account ownership.",
      "Choose a post limit and import. The current importer hosts media copies for playback. Review imported items in Portfolio; this is not an embed-only integration.",
    ],
  },
  {
    id: "supplies",
    title: "Order studio supplies",
    route: "/supplies",
    steps: [
      "Choose a supplier, review variants and stock, and add quantities to your order.",
      "Review delivery and the final total before paying. Supply orders keeps the order status and any supplier handoff link together.",
    ],
  },
  {
    id: "notifications",
    title: "Manage reminders and message templates",
    route: "/settings?section=notifications",
    steps: [
      "Enable device notifications when you want booking and message updates. Device and browser permissions may need to be enabled too.",
      "Templates save wording for reuse. Saving a template alone does not schedule or send a message.",
    ],
  },
  {
    id: "plans",
    title: "Choose your artist plan",
    route: "/subscriptions",
    steps: [
      "Compare Free, Pro and Studio using the current prices and payment fees shown here.",
      "Review the subscription checkout before paying. Existing subscriptions can be managed through the billing portal.",
    ],
  },
];
const percent = (rate: number) => `${Math.round(rate * 1000) / 10}%`;
/** A supplier's store is charged as the Free tier, so its fee comes from there. */
export const SUPPLIER_FEE_STEP = `The Supplier fee is ${percent(PAYMENT_TIERS.free.artistFeeRate)} of each sale in your Tattoi store, worked out on products plus delivery. The buyer also pays a ${percent(PAYMENT_TIERS.free.platformFeeRate)} Booking fee, at least $${MIN_PLATFORM_FEE_CENTS / 100}.`;
export const supplierGuides: Guide[] = [
  {
    id: "supplier-day",
    title: "Review your store day",
    route: "/dashboard",
    steps: [
      "Today shows paid orders needing fulfilment, low stock and recorded sales.",
      "Open Orders to review purchases, or Products to check your prices, stock and what is on sale.",
    ],
  },
  {
    id: "supplier-products",
    title: "Review your products",
    route: "/merchant/products",
    steps: [
      "Set the prices, delivery and stock you want to sell on Tattoi here. Search to find a product.",
      "If your Shopify store is connected, Tattoi can lower its stock to match Shopify. It never raises stock by itself. After you restock, choose Use Shopify’s count in Settings or change the stock here.",
    ],
  },
  {
    id: "supplier-orders",
    title: "Fulfil an order",
    route: "/merchant/orders",
    steps: [
      "Select a paid order and check items, quantities and delivery details.",
      "Send the order yourself, then mark it fulfilled here. Tattoi does not book a courier.",
      "Tattoi orders do not appear in Shopify. If you sell the same stock there, enter the order in Shopify yourself so its stock stays right.",
    ],
  },
  {
    id: "supplier-payments",
    title: "Connect supplier payments",
    route: "/settings",
    steps: [
      "Open Payments and complete Stripe’s business and bank setup.",
      "Check the returned account status. Products can only be purchased when the store and payment account are ready.",
      SUPPLIER_FEE_STEP,
    ],
  },
  {
    id: "supplier-shopify",
    title: "Connect your Shopify store",
    route: "/settings",
    steps: [
      "Follow the numbered steps to make a small app in Shopify’s Dev Dashboard, then enter your store domain, Client ID and Client secret. An older token still works.",
      "Choose Import products. New products start hidden so you can check them. Importing again keeps your Tattoi prices and stock.",
      "Disconnect at any time. Your products and orders in Tattoi stay as they are.",
    ],
  },
  {
    id: "supplier-account",
    title: "Update your business details",
    route: "/settings",
    steps: [
      "Review the business name, contact details and store setup before sharing your storefront.",
      "Use Account for your personal profile and notifications. Keep business and bank details current so orders can be fulfilled.",
    ],
  },
];
const clientGuides: Guide[] = [
  {
    id: "client-booking",
    title: "Follow your booking",
    route: "/bookings",
    steps: [
      "Your booking shows the artist, dates and next action. Open it for messages, files, forms and payments.",
      "Review the full plan before paying the deposit. Dates are confirmed after payment confirmation.",
    ],
  },
  {
    id: "client-message",
    title: "Talk with your artist",
    route: "/conversations",
    steps: [
      "Open your artist’s conversation to send questions and reference images.",
      "Your booking plan stays with the same conversation. Check its dates, estimate and deposit before accepting.",
    ],
  },
  {
    id: "client-profile",
    title: "Prepare for your appointment",
    route: "/profile",
    steps: [
      "Keep your contact details up to date and review any forms your artist has issued.",
      "Complete each required form carefully. For an earlier appointment, open My booking and turn on Earlier time.",
    ],
  },
];

/** The native app shows studio membership status only, so its guide says nothing about billing. */
const NATIVE_STUDIO_STEPS = [
  "Use Schedule to see active team members’ appointments. Open your own booking to manage it; other artists’ appointment details are read-only.",
  "Team shows pending invitations and active members.",
  "Membership shows whether the studio is active. The shared team schedule is separate from chair rental or commission accounting.",
];

export default function Guides() {
  const { user } = useAuth();
  const [, go] = useLocation();
  const tour = useTooltipTour();
  const [search, setSearch] = useState("");
  // The native app has no plan comparison or subscription checkout to walk through.
  const native = isNativeApp();
  const guides = (
    user?.role === "merchant"
      ? supplierGuides
      : user?.role === "client"
        ? clientGuides
        : artistGuides
  )
    .filter(guide => !native || guide.route !== "/subscriptions")
    .map(guide =>
      native && guide.id === "studio"
        ? { ...guide, steps: NATIVE_STUDIO_STEPS }
        : guide
    );
  return (
    <Screen
      title="Guided walkthroughs"
      subtitle="A little guidance, right where you work."
      back={user?.role === "merchant" ? "/account-settings" : "/settings"}
    >
      {(user?.role === "artist" || user?.role === "admin") && (
        <Section title="Practise with a mock client">
          <Row
            title="Artist practice workspace"
            detail="Private mock bookings, payments, promotions and client responses"
            onClick={() => go("/practice")}
          />
        </Section>
      )}
      <SearchField
        value={search}
        onChange={setSearch}
        label="Find a walkthrough"
      />
      <p className="v3-muted">
        Use the question mark on any page or feature sheet. The island moves
        between its controls and follows you when you open a tab, record or
        booking step.
      </p>
      <Section title="Every page and feature">
        {TOUR_CATALOGUE.filter(
          item =>
            !(native && item.route === "/subscriptions") &&
            item.roles.includes(user?.role || "client") &&
            (item.title + item.detail)
              .toLowerCase()
              .includes(search.toLowerCase())
        ).map(item => (
          <Row
            key={item.route}
            title={item.title}
            detail={
              native && item.route === "/studio"
                ? "Schedule, team, invitations and membership."
                : item.detail
            }
            onClick={() =>
              go(
                item.route +
                  (item.route.includes("?") ? "&" : "?") +
                  "walkthrough=1"
              )
            }
          />
        ))}
      </Section>
      <Section title="Choose a workflow">
        {guides
          .filter(g => g.title.toLowerCase().includes(search.toLowerCase()))
          .map(guide => (
            <Row
              key={guide.id}
              title={guide.title}
              detail="Contextual steps for this page and its features"
              onClick={() => {
                go(
                  guide.route +
                    (guide.route.includes("?") ? "&" : "?") +
                    "walkthrough=1"
                );
              }}
            />
          ))}
      </Section>
    </Screen>
  );
}
