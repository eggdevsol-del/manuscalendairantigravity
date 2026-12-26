import { useParams, useSearch } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import {
  bookingDate,
  eventDate,
  money,
} from "@/features/workspace/bookingPresentation";
import { methodLabel, orderLabel } from "@/features/storefront/orderWords";
import { TrackingFact } from "@/features/storefront/TrackingFact";
import { deviceZone } from "../flow/home/zoneTime";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@shared/support";
import { Feedback, Panel, Row, Screen } from "../design/primitives";

/**
 * /order/:id?session_id=cs_… One store order, for anyone holding its link, signed in or not. It must
 * never show the buyer's name, address, email or phone number.
 */
export default function OrderStatus() {
  const { user } = useAuth();
  const orderId = Number(useParams<{ id: string }>().id);
  const sessionId = new URLSearchParams(useSearch()).get("session_id") || "";
  const valid =
    Number.isSafeInteger(orderId) &&
    orderId > 0 &&
    sessionId.startsWith("cs_") &&
    sessionId.length <= 255;
  const query = trpc.storefront.getOrderStatus.useQuery(
    { orderId, sessionId },
    { enabled: valid, retry: 1 }
  );
  const order = query.data;
  const missing = !valid || query.error?.data?.code === "NOT_FOUND";
  return (
    <Screen
      title={valid ? `Order #${orderId}` : "Your order"}
      publicView={!user}
    >
      {missing ? (
        <Panel>
          <h2>We can’t find this order</h2>
          <p>
            Open the full link you were given. If it still doesn’t work, email{" "}
            <a href={SUPPORT_MAILTO}>{SUPPORT_EMAIL}</a>.
          </p>
        </Panel>
      ) : (
        <Feedback
          loading={query.isLoading}
          error={query.error}
          onRetry={() => query.refetch()}
        />
      )}
      {order && (
        <Panel>
          <h2 role="status">{orderLabel(order)}</h2>
          <p>
            {[
              order.sellerName,
              order.createdAt && bookingDate(order.createdAt, deviceZone()),
              order.fulfillmentMethod && methodLabel(order.fulfillmentMethod),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {order.refunded && (
            <p>
              This order was refunded to the card you paid with. Refunds usually
              show within 5 to 10 business days.
            </p>
          )}
          {order.status === "cancelled" && !order.refunded && (
            <p>This checkout closed before it was paid.</p>
          )}
          {order.items?.map(item => (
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
          {order.eventAccess?.map((event, index) => (
            <Panel key={index}>
              <h2>{event.title}</h2>
              <p>{eventDate(event.date, event.timeZone)}</p>
              {event.locationUrl &&
                (/^https:\/\//i.test(event.locationUrl) ? (
                  <a
                    className="v3-action v3-action-secondary"
                    href={event.locationUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open event details
                  </a>
                ) : (
                  <p>{event.locationUrl}</p>
                ))}
            </Panel>
          ))}
          <dl className="v3-facts">
            {order.fulfillmentMethod === "delivery" && (
              <div>
                <dt>Delivery</dt>
                <dd>
                  {order.shippingCostCents > 0
                    ? money(order.shippingCostCents, order.currency)
                    : "Free"}
                </dd>
              </div>
            )}
            {order.platformFeeCents > 0 && (
              <div>
                <dt>Booking fee</dt>
                <dd>{money(order.platformFeeCents, order.currency)}</dd>
              </div>
            )}
            <div>
              <dt>Total</dt>
              <dd>
                <strong>
                  {money(
                    order.totalAmountCents + order.platformFeeCents,
                    order.currency
                  )}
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
          <p className="v3-muted">
            Need help with this order? Email{" "}
            <a href={SUPPORT_MAILTO}>{SUPPORT_EMAIL}</a> and quote the order
            number.
          </p>
        </Panel>
      )}
    </Screen>
  );
}
