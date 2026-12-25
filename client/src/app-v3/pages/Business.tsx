import { EarningsChart } from "../components/EarningsChart";
import { DetailsSheet } from "../components/DetailsSheet";
import {
  Wallet,
  CalendarDays,
  UserRound,
  Package,
  Settings,
  Users,
  ListChecks,
  TicketPercent,
} from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { StorePhone } from "../components/StoreParts";
import { trpc } from "@/lib/trpc";
import { money } from "@/features/workspace/bookingPresentation";
import { Feedback, Panel, Row, Screen } from "../design/primitives";
import { MoneyScreen } from "../flow/money/MoneyScreen";
import { useArtistZone } from "../flow/home/useArtistZone";
export default function Business() {
  // days are the artist's own, as on Money, so nothing is asked for until their zone is known
  const { zone, ready } = useArtistZone();
  const earnings = trpc.payouts.earningsBreakdown.useQuery(
    { period: "30d", timeZone: zone },
    { enabled: ready }
  );
  return (
    <Screen title="Business" subtitle="Your studio, at a glance">
      <Feedback
        loading={!ready || earnings.isLoading}
        error={earnings.error}
        onRetry={() => earnings.refetch()}
      />
      {earnings.data && (
        <Panel tone="next">
          <span className="simple-eyebrow" data-tour-title="Last 30 days">
            Last 30 days
          </span>
          <h2>{money(earnings.data.netCents)}</h2>
          <p>Net earnings</p>
          <EarningsChart
            daily={earnings.data.daily || []}
            timeZone={earnings.data.timeZone || zone}
          />
          <Row title="Income & payouts" href="/money" />
        </Panel>
      )}
      <div className="simple-business-list">
        <Row
          title="Income & payouts"
          detail="Payments, transactions and your balance"
          icon={<Wallet />}
          href="/money"
        />
        <Row
          title="Services & availability"
          detail="Pricing, working hours and time off"
          icon={<CalendarDays />}
          href="/work-hours"
        />
        <Row
          title="Profile & portfolio"
          detail="Your work and public booking page"
          icon={<UserRound />}
          href="/artist-profile"
        />
        <Row
          title="Offers and vouchers"
          detail="Create, send and manage them"
          icon={<TicketPercent />}
          href="/offers"
        />
        <Row
          title="Shopfront"
          detail="Products, orders and events"
          icon={<Package />}
          href="/shopfront"
        />
        <Row
          title="Supplies"
          detail="Stock and supplier orders"
          icon={<Package />}
          href="/supplies"
        />
        <Row
          title="Studio"
          detail="Your people and shared workspace"
          icon={<Users />}
          href="/studio"
        />
        <Row
          title="Account & settings"
          detail="Notifications, subscriptions and preferences"
          icon={<Settings />}
          href="/settings"
        />
      </div>
      <DetailsSheet title="Daily tools">
        <Row
          title="Needs attention"
          detail="Your tasks and today's appointments"
          href="/dashboard"
        />
        <Row title="Waitlist" href="/waitlist" />
      </DetailsSheet>
    </Screen>
  );
}
export function Shopfront() {
  const { user } = useAuth();
  const settings = trpc.artistSettings.get.useQuery();
  const products = trpc.storefront.getProducts.useQuery();
  const slug = settings.data?.publicSlug;
  // With a booking link, the phone shows the public shop exactly as clients load it.
  const store = trpc.storefront.getArtistStorefront.useQuery(
    { slug: slug || "" },
    { enabled: !!slug }
  );
  return (
    <Screen
      title="Shopfront"
      back="/business"
      subtitle="Your products and experiences"
    >
      {slug && store.data ? (
        <StorePhone
          label="Your shop on a client’s phone"
          name={store.data.artistName}
          open
          status={`tattoi.app/shop/${slug}`}
          products={store.data.products}
          currency={store.data.currency || "AUD"}
        />
      ) : (
        settings.data &&
        !slug &&
        products.data && (
          <StorePhone
            label="Your shop on a client’s phone"
            name={settings.data.displayName || user?.name || "Your shop"}
            open={false}
            status="Choose a booking link to open your shop"
            products={products.data}
            currency="AUD"
          />
        )
      )}
      <div className="simple-business-list">
        <Row
          title="Products"
          detail="Catalogue, prices and availability"
          icon={<Package />}
          href="/products"
        />
        <Row
          title="Orders"
          detail="Payments and fulfilment"
          icon={<ListChecks />}
          href="/store-orders"
        />
        <Row
          title="Events"
          detail="Workshops and registrations"
          icon={<CalendarDays />}
          href="/artist-events"
        />
        <Row
          title="Public profile"
          detail="Manage your public presence and booking link"
          icon={<UserRound />}
          href="/artist-profile"
        />
      </div>
    </Screen>
  );
}
/**
 * Money: what came in week by week and what is still to come, on one river that is also the week
 * slider; three facts; the chosen week's payments or sittings; what is still to collect; the recent
 * payments, each opening its sheet; and the plan card. Payments and payouts that have no place here
 * stay one tap away: Bank and payouts, and the full payment history with transfers to the bank.
 */
export function Money() {
  return <MoneyScreen />;
}
