import { Button, Card, Steps } from "../controls";
import { Icon } from "../icons";
import { ItemArt } from "./parts";
import {
  countOf,
  dateText,
  dayText,
  optionLabel,
  orderState,
  plural,
  supplyMoney,
  type SupplyOrder,
} from "./supplyData";
import type { StoreProduct, StoreVariant } from "../../design/supplyStore";

/**
 * The newest order still on its way: a checkout that may be confirming, or a recent paid order, as one
 * status line, with steps only where Tattoi passes the order on to the supplier's own store.
 */
export function InFlightCard({
  order,
  now = Date.now(),
}: {
  order: SupplyOrder;
  now?: number;
}) {
  const state = orderState(order);
  const supplier = order.supplier?.name || "the supplier";
  const day = dayText(order.createdAt, now);
  const sent = state.step === 3;
  return (
    <Card strong className="tf-sup-flight" role="status">
      <div className="tf-line tf-line--top">
        <span className="tf-sup-flight-icon" aria-hidden="true">
          <Icon
            name={sent ? "truck" : order.status === "paid" ? "check" : "card"}
            size={20}
          />
        </span>
        <div className="tf-grow">
          <h2 className="tf-h">
            {order.status === "pending"
              ? "Checkout not finished"
              : sent
                ? `With ${supplier}`
                : "Paid"}
          </h2>
          <p className="tf-sub">
            {plural(countOf(order.items), "item")},{" "}
            {supplyMoney(order.totalCents, order.currency)}.{" "}
            {order.status === "pending" ? "Checkout started" : "Ordered"}{" "}
            {/^(Today|Yesterday)$/.test(day) ? day.toLowerCase() : day}.{" "}
            {state.detail}
          </p>
        </div>
      </div>
      {state.steps && state.step !== null ? (
        <Steps
          labels={state.steps}
          current={state.step}
          label="Order progress"
        />
      ) : null}
    </Card>
  );
}

export type AgainLine = {
  product: StoreProduct;
  variant: StoreVariant;
  quantity: number;
};

/**
 * Order again: a past paid order, matched to today's catalogue, offered into this visit's tray. There
 * is no standing order to keep: the tray lasts for this visit on this device, and says so.
 */
export function OrderAgainCard({
  order,
  lines,
  currency,
  onAdd,
}: {
  order: SupplyOrder;
  lines: AgainLine[];
  currency: string;
  onAdd: () => void;
}) {
  const count = lines.reduce((n, l) => n + l.quantity, 0);
  const total = lines.reduce(
    (n, l) => n + l.quantity * l.variant.priceCents,
    0
  );
  const missing = order.items.length - lines.length;
  return (
    <Card className="tf-sup-again" aria-labelledby="tf-sup-again-title">
      <div className="tf-sup-head">
        <h2 className="tf-h" id="tf-sup-again-title">
          Order again
        </h2>
        <p className="tf-cap">
          Your {dateText(order.createdAt)} order, at today’s prices
        </p>
      </div>
      <ul className="tf-sup-again-lines">
        {lines.slice(0, 4).map(l => (
          <li key={l.variant.id}>
            <ItemArt imageUrl={l.product.imageUrl} size={40} />
            <span className="tf-grow">
              <span className="tf-sup-order-line-name">
                {l.quantity} × {l.product.title}
              </span>
              {optionLabel(l.variant.name) ? (
                <span className="tf-cap tf-sup-block">
                  {optionLabel(l.variant.name)}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {lines.length > 4 ? (
        <p className="tf-cap">and {plural(lines.length - 4, "more line")}</p>
      ) : null}
      <Button block icon="refund" onClick={onAdd}>
        Add {count} to your tray, {supplyMoney(total, currency)}
      </Button>
      <p className="tf-cap">
        {missing > 0
          ? `${plural(missing, "item")} from that order ${missing === 1 ? "is" : "are"} no longer in stock and ${missing === 1 ? "is" : "are"} left out. `
          : ""}
        Your tray is kept for this visit on this device. Nothing is ordered
        until you pay at checkout.
      </p>
    </Card>
  );
}
