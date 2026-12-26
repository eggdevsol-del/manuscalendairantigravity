import { useEffect, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import {
  bookingDate,
  eventDate,
  money,
} from "@/features/workspace/bookingPresentation";
import {
  Action,
  Feedback,
  Panel,
  Row,
  Screen,
  SearchField,
  Section,
  Status,
} from "../design/primitives";
import { LiveStage } from "../design/live";
import { OrderTrack } from "../components/DetailStages";
import { methodLabel, orderLabel } from "@/features/storefront/orderWords";
import { TrackingFact } from "@/features/storefront/TrackingFact";
import { useSearch } from "wouter";
import { Button, Card, FlowScreen, TextField, TopBar } from "../flow";
import { deviceZone } from "../flow/home/zoneTime";
import {
  LoadState,
  OrdersCard,
  awaitingPayment,
  plural,
  type SupplyOrder as SupplyOrderRow,
} from "../flow/supplies";
import "../flow/supplies/supplies.css";
export default function Purchases() {
  const { user } = useAuth();
  const query = trpc.storefront.getPurchases.useQuery();
  const [search, setSearch] = useState("");
  // an alert or email about one order opens it: /purchases?order=12
  const linked = Number(new URLSearchParams(useSearch()).get("order")) || null;
  const [selected, setSelected] = useState<number | null>(linked);
  useEffect(() => {
    if (linked) setSelected(linked);
  }, [linked]);
  const order = query.data?.find(order => order.id === selected);
  const filtered = query.data?.filter(order =>
    `#${order.id} ${order.items.map(item => item.name).join(" ")}`
      .toLowerCase()
      .includes(search.toLowerCase())
  );
  return (
    <Screen
      title="Your purchases"
      subtitle="Orders and event registrations."
      back={
        user?.role === "client"
          ? "/profile"
          : user?.role === "merchant"
            ? "/settings"
            : "/business"
      }
    >
      <Feedback
        loading={query.isLoading}
        error={query.error}
        onRetry={() => query.refetch()}
      />
      {order ? (
        <Section
          title={`Order #${order.id}`}
          action={
            <Action tone="quiet" onClick={() => setSelected(null)}>
              All purchases
            </Action>
          }
        >
          {(order.status === "paid" || order.status === "fulfilled") &&
            order.fulfillmentMethod !== "digital" && (
              <OrderStage
                headline={
                  order.status === "fulfilled"
                    ? order.fulfillmentMethod === "pickup"
                      ? "Ready"
                      : "Sent"
                    : "Paid"
                }
                detail={`Ordered ${new Date(order.createdAt).toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" })} · ${money(order.totalAmountCents + (order.platformFeeCents || 0), order.currency)} ${order.currency.toUpperCase()}`}
                steps={[
                  "Ordered",
                  "Paid",
                  order.fulfillmentMethod === "pickup" ? "Ready" : "Sent",
                ]}
                reached={order.status === "fulfilled" ? 2 : 1}
              />
            )}
          <Panel>
            <Status>{orderLabel(order)}</Status>
            <p>
              {[
                order.sellerName,
                bookingDate(order.createdAt, deviceZone()),
                methodLabel(order.fulfillmentMethod),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {order.refunded && (
              <p>
                This order was refunded to the card you paid with. Refunds
                usually show within 5 to 10 business days.
              </p>
            )}
            {order.items.map(item => (
              <Row
                key={item.id}
                title={`${item.quantity} × ${item.name}`}
                trailing={
                  <strong>
                    {money(item.quantity * item.priceCents, order.currency)}
                  </strong>
                }
              />
            ))}
            {order.items
              .filter(item => item.eventAccess)
              .map(item => (
                <Panel key={`access-${item.id}`}>
                  <h2>{item.eventAccess!.title}</h2>
                  <p>
                    {eventDate(
                      item.eventAccess!.date,
                      item.eventAccess!.timeZone
                    )}
                  </p>
                  {item.eventAccess!.locationUrl &&
                    (/^https:\/\//i.test(item.eventAccess!.locationUrl) ? (
                      <a
                        className="v3-action v3-action-secondary"
                        href={item.eventAccess!.locationUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open event details
                      </a>
                    ) : (
                      <p>{item.eventAccess!.locationUrl}</p>
                    ))}
                </Panel>
              ))}
            <dl className="v3-facts">
              {order.shippingCostCents > 0 && (
                <div>
                  <dt>Delivery</dt>
                  <dd>{money(order.shippingCostCents, order.currency)}</dd>
                </div>
              )}
              <div>
                <dt>Order value</dt>
                <dd>
                  {money(order.totalAmountCents, order.currency)}{" "}
                  {order.currency.toUpperCase()}
                </dd>
              </div>
              {order.platformFeeCents > 0 && (
                <div>
                  <dt>Booking fee</dt>
                  <dd>{money(order.platformFeeCents, order.currency)}</dd>
                </div>
              )}
              <div>
                <dt>Total charged</dt>
                <dd>
                  <strong>
                    {money(
                      order.totalAmountCents + (order.platformFeeCents || 0),
                      order.currency
                    )}{" "}
                    {order.currency.toUpperCase()}
                  </strong>
                </dd>
              </div>
              {order.dispatchedAt && (
                <div>
                  <dt>
                    {order.fulfillmentMethod === "delivery" ? "Sent" : "Ready"}
                  </dt>
                  <dd>{bookingDate(order.dispatchedAt, deviceZone())}</dd>
                </div>
              )}
              <TrackingFact
                carrier={order.carrier}
                trackingNumber={order.trackingNumber}
              />
            </dl>
          </Panel>
        </Section>
      ) : (
        <>
          <SearchField
            value={search}
            onChange={setSearch}
            label="Search purchases"
            placeholder="Order number or product"
          />
          {!query.isLoading && !query.error && !filtered?.length && (
            <Panel>
              <p>{search ? "No matching purchases." : "No purchases yet."}</p>
              <p className="v3-muted">
                Paid orders placed while signed in appear here. For guest
                purchases, use the link from your order email or the page shown at checkout.
              </p>
            </Panel>
          )}
          {filtered?.map(order => (
            <Row
              key={order.id}
              title={`Order #${order.id}`}
              detail={`${order.items.map(item => item.name).join(", ")} · ${bookingDate(order.createdAt, deviceZone())}`}
              trailing={<Status>{orderLabel(order)}</Status>}
              onClick={() => setSelected(order.id)}
            />
          ))}
        </>
      )}
    </Screen>
  );
}
/**
 * Every supply order, newest first, opening in place. The same list sits on Supplies; this page keeps
 * the links that name an order (/supply-orders?order=12) and a search for a long history.
 */
export function SupplyOrders() {
  const orderId = Number(new URLSearchParams(useSearch()).get("order"));
  const query = trpc.supplierOrders.getSupplierOrders.useQuery(undefined, {
    // only while a checkout started in the last hour may still be confirming
    refetchInterval: q =>
      (q.state.data as SupplyOrderRow[] | undefined)?.some(o =>
        awaitingPayment(o)
      )
        ? 15000
        : false,
  });
  const [search, setSearch] = useState("");
  const [now] = useState(() => Date.now());
  const all = (query.data || []) as SupplyOrderRow[];
  const words = search.trim().toLowerCase();
  const filtered = all.filter(order =>
    `${order.id} #${order.id} ${order.supplier?.name} ${order.items.map(item => item.productTitle).join(" ")}`
      .toLowerCase()
      .includes(words)
  );
  // Order lines keep no photo; the catalogue of an open link's supplier still has one while it sells it.
  const linked = all.find(order => order.id === orderId);
  const catalogue = trpc.suppliers.getSupplierProducts.useQuery(
    { supplierId: linked?.supplierId ?? 0 },
    { enabled: !!linked && linked.supplier?.isActive === 1 }
  );
  const photo = (item: SupplyOrderRow["items"][number]) =>
    (
      catalogue.data?.find(p => p.id === item.supplierProductId) ??
      catalogue.data?.find(p => p.title.trim() === item.productTitle.trim())
    )?.imageUrl;
  return (
    <FlowScreen name="supply-orders" tourTitle="Supply orders">
      <TopBar title="Supply orders" back="/supplies" align="left" />
      <p className="tf-sub tf-sup-status">
        What each order was charged and where its payment is. Shipping
        confirmation comes from the supplier.
      </p>
      {all.length > 5 ? (
        <TextField
          label="Search supply orders"
          hideLabel
          type="search"
          placeholder="Search by supplier, item or order number"
          value={search}
          onChange={setSearch}
        />
      ) : null}
      <LoadState
        loading={query.isLoading}
        error={query.error}
        what="your supply orders"
        onRetry={() => void query.refetch()}
      />
      {query.data && !all.length ? (
        <Card className="tf-sup-again">
          <h2 className="tf-h">No supply orders yet</h2>
          <p className="tf-sub">
            Orders you pay for in Supplies show here, with where each one is.
          </p>
          <Button href="/supplies">Go to Supplies</Button>
        </Card>
      ) : null}
      {all.length && !filtered.length ? (
        <p className="tf-sub tf-sup-empty">No supply orders match.</p>
      ) : null}
      {filtered.length ? (
        <OrdersCard
          key={words}
          orders={filtered}
          title={
            words ? plural(filtered.length, "match", "matches") : "All orders"
          }
          openId={Number.isInteger(orderId) && orderId > 0 ? orderId : null}
          showAll
          photo={photo}
          now={now}
        />
      ) : null}
    </FlowScreen>
  );
}

/** Where an order is, in large type, with its steps when it is still moving. */
function OrderStage({
  headline,
  detail,
  steps,
  reached,
}: {
  headline: string;
  detail: string;
  steps: string[] | null;
  reached: number;
}) {
  return (
    <LiveStage className="iosm-ss-track" label={`${headline}. ${detail}`}>
      <b>{headline}</b>
      <small>{detail}</small>
      {steps && <OrderTrack steps={steps} reached={reached} />}
    </LiveStage>
  );
}
