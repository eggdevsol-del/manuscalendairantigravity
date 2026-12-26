import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@shared/support";
import { useEffect, useState } from "react";
import { useSearch } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import {
  Package,
  ShoppingBag,
  Settings as SettingsIcon,
  CreditCard,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { bookingDate, money } from "@/features/workspace/bookingPresentation";
import { methodLabel, orderLabel } from "@/features/storefront/orderWords";
import { TrackingFact } from "@/features/storefront/TrackingFact";
import { deliveryLines } from "@shared/deliveryAddress";
import {
  BOOKING_FEE_MINIMUM,
  BOOKING_FEE_PERCENT,
  SUPPLIER_FEE_PERCENT,
} from "@shared/feeWords";
import {
  Action,
  ActionLink,
  Feedback,
  Panel,
  Row,
  Screen,
  SearchField,
  Section,
  Status,
  Tabs,
} from "../design/primitives";
import { LiveStage, StageNumber } from "../design/live";
import { deviceZone } from "../flow/home/zoneTime";
import { OrderTrack } from "../components/DetailStages";
import { RefundOrder, SendOrder } from "../components/StoreOrderActions";
import { StorePhone } from "../components/StoreParts";
import { ShopifyCatalogue as ShopifySyncTier } from "./Integrations";
export default function SupplierToday() {
  const profile = trpc.merchantAuth.getMerchantProfile.useQuery();
  const utils = trpc.useUtils();
  const publish = trpc.merchantAuth.setStorePublished.useMutation({ onSuccess: async () => {
    await Promise.all([profile.refetch(), utils.suppliers.getSuppliers.invalidate(), utils.storefront.getProducts.invalidate(), utils.storefront.getArtistStorefront.invalidate()]);
  } });
  const stripe = trpc.merchantAuth.getMerchantStripeStatus.useQuery();
  const stats = trpc.merchantAuth.getDashboardStats.useQuery();
  const products = trpc.storefront.getProducts.useQuery();
  const data = stats.data;
  return (
    <Screen
      title="Store"
      subtitle={profile.data?.businessName || "Your store at a glance"}
      back="/dashboard"
    >
      <Feedback
        loading={stats.isLoading}
        error={stats.error || profile.error}
        onRetry={() => {
          void stats.refetch();
          void profile.refetch();
        }}
      />
      {profile.data && (
        <StorePhone
          label="Your store as artists see it"
          name={profile.data.businessName || "Your store"}
          open={profile.data.status === "active"}
          status={profile.data.status === "active" ? "Open on Tattoi" : "Hidden from artists"}
          products={products.data || []}
          currency={profile.data.country === "NZ" ? "NZD" : "AUD"}
        />
      )}
      {profile.data && <Panel>
        <Status>{profile.data.status === "active" ? "Live on Tattoi" : profile.data.status === "suspended" ? "Suspended" : "Draft · only you can see your store"}</Status>
        <p className="v3-muted">{profile.data.status === "active" ? "Artists can find your store and browse your published products." : "Publish the products you want to sell, then publish your store here."}</p>
        {stripe.data && !stripe.data.chargesEnabled && (
          <p>Buyers can’t pay yet. Finish setting up payments below.</p>
        )}
        {publish.error && <p role="alert">{publish.error.message}</p>}
        <Action disabled={publish.isPending || profile.data.status === "suspended"}
          onClick={() => publish.mutate({ published: profile.data!.status !== "active" })}>
          {publish.isPending ? "Updating store…" : profile.data.status === "active" ? "Unpublish store" : "Publish store"}
        </Action>
      </Panel>}
      {data && (
        <div className="v3-grid">
          <Section title="Needs you">
            <Row
              title={`${data.pendingOrders} orders to fulfil`}
              detail="Paid orders ready for their next step"
              icon={<Package />}
              href="/merchant/orders"
            />
            <Row
              title={`${data.lowStockItems} products running low`}
              detail="Check availability and stock levels"
              icon={<ShoppingBag />}
              href="/merchant/products"
            />
          </Section>
          <Section title="Tattoi sales">
            <Panel>
              <h2>
                {new Intl.NumberFormat("en-AU", {
                  style: "currency",
                  currency: profile.data?.country === "NZ" ? "NZD" : "AUD",
                }).format(data.revenueCents / 100)}
              </h2>
              <p>Paid and sent orders, before the Supplier fee.</p>
              <Row
                title="Total orders"
                trailing={<strong>{data.totalOrders}</strong>}
              />
            </Panel>
          </Section>
        </div>
      )}
      <Section title="Manage your sales channel">
        <Row
          title="Catalogue & stock"
          detail="Manage products available to artists"
          href="/merchant/products"
        />
        <Row
          title="Add your products"
          detail="Bring them in from your store, or type them in"
          href="/merchant/import"
        />
        <Row
          title="Shopify connection"
          detail="Read products and stock from your Shopify store"
          href="/settings"
        />
        <Row
          title="Artist conversations"
          detail="Help customers with their orders"
          href="/conversations"
        />
      </Section>
      <SupplierPayments />
      <Row
        title="Store settings"
        detail="Business details, account and integrations"
        icon={<SettingsIcon />}
        href="/settings"
      />
    </Screen>
  );
}
export function SupplierOrders() {
  const { user } = useAuth();
  const [tab, setTab] = useState<"To fulfil" | "Fulfilled" | "All">(
    "To fulfil"
  );
  const [search, setSearch] = useState("");
  // an alert or email about one order opens it: /merchant/orders?order=12
  const linked = Number(new URLSearchParams(useSearch()).get("order")) || null;
  const [selected, setSelected] = useState<number | null>(linked);
  useEffect(() => {
    if (linked) setSelected(linked);
  }, [linked]);
  const supplier = user?.role === "merchant";
  const query = trpc.storefront.getOrders.useQuery();
  const utils = trpc.useUtils();
  const changed = () => {
    void query.refetch();
    if (supplier) void utils.merchantAuth.getDashboardStats.invalidate();
  };
  const orders = (query.data || []).filter(
    o =>
      (tab === "All" ||
        o.status === (tab === "To fulfil" ? "paid" : "fulfilled")) &&
      `${o.id} ${o.buyerName} ${o.buyerEmail}`
        .toLowerCase()
        .includes(search.toLowerCase())
  );
  const order = query.data?.find(o => o.id === selected);
  return (
    <Screen
      title="Orders"
      subtitle="From paid to delivered"
      wide
      back={user?.role === "merchant" ? undefined : "/artist-profile"}
      subheader={
        <Tabs
          items={["To fulfil", "Fulfilled", "All"] as const}
          value={tab}
          onChange={setTab}
          label="Order status"
        />
      }
    >
      <SearchField
        value={search}
        onChange={setSearch}
        label="Search orders"
        placeholder="Order number or customer"
      />
      <Feedback
        loading={query.isLoading}
        error={query.error}
        onRetry={() => query.refetch()}
      />
      <div className={`v3-client-layout ${selected ? "has-selection" : ""}`}>
        <section className="v3-client-list">
          {orders.map(o => (
            <Row
              key={o.id}
              title={`Order #${o.id}`}
              detail={`${o.buyerName || o.buyerEmail || "Customer"} · ${money(o.totalAmountCents, o.currency)}`}
              onClick={() => setSelected(o.id)}
              trailing={
                <Status tone={o.status === "fulfilled" ? "success" : "neutral"}>
                  {orderLabel(o)}
                </Status>
              }
            />
          ))}
          {!query.isLoading && !orders.length && (
            <Feedback
              empty={
                tab === "To fulfil"
                  ? "You’re all caught up. New paid orders will appear here."
                  : "No matching orders."
              }
            />
          )}
        </section>
        <aside className="v3-client-detail">
          {order ? (
            <div className="v3-stack">
              <Action tone="quiet" onClick={() => setSelected(null)}>
                All orders
              </Action>
              <h2 className="v3-detail-title">Order #{order.id}</h2>
              <p className="v3-muted">{bookingDate(order.createdAt, deviceZone())}</p>
              {order.status !== "cancelled" && (
                <LiveStage
                  className="iosm-detail-stage"
                  label={`Order #${order.id}: ${orderLabel(order)}`}
                >
                  <OrderTrack
                    steps={[
                      "Ordered",
                      "Paid",
                      order.fulfillmentMethod === "delivery" ? "Sent" : "Ready",
                    ]}
                    reached={
                      order.status === "fulfilled"
                        ? 2
                        : order.status === "paid"
                          ? 1
                          : 0
                    }
                  />
                  <StageNumber
                    over={order.buyerName || order.buyerEmail || "Customer"}
                    value={money(order.totalAmountCents, order.currency)}
                    under={(n => `${n} ${n === 1 ? "item" : "items"}`)(
                      order.items.reduce((n, i) => n + i.quantity, 0)
                    )}
                  />
                </LiveStage>
              )}
              <div>
                <Status tone={order.refunded ? "warning" : "neutral"}>
                  {orderLabel(order)}
                </Status>
              </div>
              <Section title="Items">
                {order.items.map(i => (
                  <Row
                    key={i.id}
                    title={`${i.quantity} × ${i.productName || i.product?.title || "Item"}`}
                    trailing={
                      <strong>
                        {money(
                          i.priceAtPurchaseCents * i.quantity,
                          order.currency
                        )}
                      </strong>
                    }
                  />
                ))}
              </Section>
              <OrderMoney order={order} supplier={supplier} />
              <Section title={methodLabel(order.fulfillmentMethod)}>
                {order.fulfillmentMethod === "delivery" && (
                  <DeliveryAddress order={order} />
                )}
                <dl className="v3-facts">
                  {order.buyerName && (
                    <div>
                      <dt>Buyer</dt>
                      <dd>{order.buyerName}</dd>
                    </div>
                  )}
                  {order.buyerEmail && (
                    <div>
                      <dt>Email</dt>
                      <dd>
                        <a href={`mailto:${order.buyerEmail}`}>
                          {order.buyerEmail}
                        </a>
                      </dd>
                    </div>
                  )}
                  {order.buyerPhone && (
                    <div>
                      <dt>Phone</dt>
                      <dd>
                        <a href={`tel:${order.buyerPhone}`}>
                          {order.buyerPhone}
                        </a>
                      </dd>
                    </div>
                  )}
                  {order.dispatchedAt && (
                    <div>
                      <dt>
                        {order.fulfillmentMethod === "delivery"
                          ? "Sent"
                          : "Ready"}
                      </dt>
                      <dd>{bookingDate(order.dispatchedAt, deviceZone())}</dd>
                    </div>
                  )}
                  <TrackingFact
                    carrier={order.carrier}
                    trackingNumber={order.trackingNumber}
                  />
                </dl>
              </Section>
              {supplier && order.status === "paid" && (
                <p className="v3-muted">
                  Tattoi orders don’t appear in Shopify or any other store you
                  run.
                </p>
              )}
              {(order.status === "paid" || order.status === "fulfilled") && (
                <>
                  <SendOrder
                    key={`send-${order.id}`}
                    order={order}
                    onSaved={changed}
                  />
                  <RefundOrder
                    key={`refund-${order.id}`}
                    order={order}
                    onRefunded={changed}
                  />
                </>
              )}
              {order.refunded && (
                <>
                  <p className="v3-muted">
                    This order was refunded in full. Don’t send it.
                  </p>
                  <RefundOrder
                    key={`refund-again-${order.id}`}
                    order={order}
                    again
                    onRefunded={changed}
                  />
                </>
              )}
            </div>
          ) : (
            <Feedback empty="Select an order to review its items and delivery details." />
          )}
        </aside>
      </div>
    </Screen>
  );
}
/** What the buyer paid the seller for, what Tattoi takes, and what the seller is left with. */
function OrderMoney({
  order,
  supplier,
}: {
  order: {
    currency: string;
    totalAmountCents: number;
    shippingCostCents: number;
    artistFeeCents: number;
    refunded?: boolean;
  };
  supplier: boolean;
}) {
  const show = (cents: number) => money(cents, order.currency);
  return (
    <dl className="v3-facts" aria-label="What you receive">
      {order.shippingCostCents > 0 && (
        <div>
          <dt>Delivery</dt>
          <dd>{show(order.shippingCostCents)}</dd>
        </div>
      )}
      <div>
        <dt>Order total</dt>
        <dd>
          <strong>{show(order.totalAmountCents)}</strong>
        </dd>
      </div>
      {!order.refunded && order.artistFeeCents > 0 && (
        <div>
          <dt>
            {supplier ? `Supplier fee, ${SUPPLIER_FEE_PERCENT}` : "Artist fee"}
          </dt>
          <dd>−{show(order.artistFeeCents)}</dd>
        </div>
      )}
      {!order.refunded && Number.isFinite(order.artistFeeCents) && (
        <div>
          <dt>You receive</dt>
          <dd>
            <strong>
              {show(order.totalAmountCents - order.artistFeeCents)}
            </strong>
          </dd>
        </div>
      )}
    </dl>
  );
}
function DeliveryAddress({
  order,
}: {
  order: { shippingAddress?: string | null; buyerName?: string | null };
}) {
  const lines = deliveryLines(order.shippingAddress, order.buyerName);
  return lines ? (
    <address style={{ fontStyle: "normal" }}>
      {lines.map((line, i) => (
        <div key={i}>{line}</div>
      ))}
    </address>
  ) : (
    <p>No delivery address was recorded. Ask the buyer before you send it.</p>
  );
}
export function SupplierSettings() {
  const query = trpc.merchantAuth.getMerchantProfile.useQuery();
  return (
    <Screen
      title="Store settings"
      subtitle="Your business, payments and connections"
    >
      <Feedback
        loading={query.isLoading}
        error={query.error}
        onRetry={() => query.refetch()}
      />
      {query.data && (
        <SupplierProfile key={query.data.id} initial={query.data} />
      )}
      <SupplierPayments />
      <Section title="Shopify">
        <ShopifySyncTier />
      </Section>
      <ActionLink href="/account-settings">
        Account, notifications & sign out
      </ActionLink>
      <p>
        Need help? Email <a href={SUPPORT_MAILTO}>{SUPPORT_EMAIL}</a>.
      </p>
    </Screen>
  );
}
function SupplierProfile({ initial }: { initial: any }) {
  const [form, setForm] = useState({
    businessName: initial.businessName,
    contactName: initial.contactName || "",
    phone: initial.phone || "",
    address: initial.address || "",
  });
  const utils = trpc.useUtils();
  const save = trpc.merchantAuth.updateProfile.useMutation({
    onSuccess: () => {
      void utils.merchantAuth.invalidate();
    },
  });
  return (
    <form
      className="v3-form"
      onSubmit={e => {
        e.preventDefault();
        save.mutate(form);
      }}
    >
      {(
        [
          ["businessName", "Business name"],
          ["contactName", "Contact name"],
          ["phone", "Phone"],
          ["address", "Business address"],
        ] as const
      ).map(([key, label]) => (
        <label key={key}>
          {label}
          <input
            required={key === "businessName"}
            type={key === "phone" ? "tel" : "text"}
            value={form[key]}
            onChange={e => {
              save.reset();
              setForm({ ...form, [key]: e.target.value });
            }}
          />
        </label>
      ))}
      {save.error && <p role="alert">{save.error.message}</p>}
      {save.isSuccess && <p role="status">Saved.</p>}
      <Action type="submit" disabled={save.isPending}>
        {save.isPending ? "Saving…" : "Save business details"}
      </Action>
      {initial.status === "active" && (
        <ActionLink href={`/shop/supplier-${initial.id}`} tone="quiet">
          Open public store
        </ActionLink>
      )}
    </form>
  );
}
function SupplierPayments() {
  const status = trpc.merchantAuth.getMerchantStripeStatus.useQuery();
  const connect = trpc.merchantAuth.connectStripe.useMutation({
    onSuccess: ({ url }) => window.location.assign(url),
  });
  const ready = status.data?.chargesEnabled && status.data?.payoutsEnabled;
  return (
    <Section title="Payments & payouts">
      <Panel>
        <div className="v3-inline">
          <CreditCard />
          <h2>{ready ? "Your payments are ready" : "Set up payments"}</h2>
        </div>
        <Feedback
          loading={status.isLoading}
          error={status.error}
          onRetry={() => status.refetch()}
        />
        {!status.isLoading && !status.error && (
          <p>
            {ready
              ? "Your account can accept payments and send payouts."
              : "Complete your business verification with Stripe to accept payments."}
          </p>
        )}
        <p className="v3-muted">
          Tattoi takes a {SUPPLIER_FEE_PERCENT} Supplier fee from each sale,
          worked out on products plus delivery. The buyer pays a{" "}
          {BOOKING_FEE_PERCENT} Booking fee (minimum {BOOKING_FEE_MINIMUM}) on
          top.
        </p>
        {!ready && (
          <Action
            disabled={connect.isPending || status.isLoading}
            onClick={() => connect.mutate()}
          >
            {connect.isPending
              ? "Opening Stripe…"
              : status.data?.connected
                ? "Resume Stripe setup"
                : "Connect Stripe"}
          </Action>
        )}
        {connect.error && <p role="alert">{connect.error.message}</p>}
        <Action tone="quiet" onClick={() => status.refetch()}>
          Check payment status
        </Action>
      </Panel>
    </Section>
  );
}
