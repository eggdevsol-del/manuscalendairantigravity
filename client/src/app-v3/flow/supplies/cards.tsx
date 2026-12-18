import { forwardRef } from "react";
import { Button, Card, Chips, Steps } from "../controls";
import { Icon } from "../icons";
import { SlideBar, type SlideBarHandle, type SlideResult } from "../SlideBar";
import { ItemArt } from "./parts";
import {
  COVER_HOURS,
  countOf,
  dateText,
  dayText,
  optionLabel,
  orderState,
  plural,
  rhythmLine,
  supplyMoney,
  usualReorder,
  type Rhythm,
  type SupplyOrder,
  type UsualItem,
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

export interface UsualCardProps {
  supplierName: string;
  /** The supplier's currency: the usual order's prices are in it. */
  currency: string;
  items: UsualItem[];
  /** How many chair hours the usual order lasts; null when the artist has not said. */
  coverHours: number | null;
  /** This supplier's reorder rhythm, for "Reorder due in N days · X chair hours booked". */
  rhythm?: Rhythm | null;
  now?: number;
  /** Saves how long the order lasts (null: not sure). Resolves once saved. */
  onCoverHours: (hours: number | null) => Promise<unknown> | void;
  /** True while a change to the usual order is being saved. */
  saving?: boolean;
  /** Opens checkout with the usual lines. Resolves once the server has priced it. */
  onReorder: () => Promise<SlideResult>;
  /** Runs once the slide has gone through: open the checkout here. */
  afterReorder: () => void;
}

/**
 * The artist's usual order with this supplier, saved on their account: its lines at today's prices
 * (sold-out ones said, and left out of a reorder), how many chair hours it lasts, when it is next due,
 * and one slide that opens secure checkout with it. The slide never pays: payment is confirmed in the
 * checkout it opens.
 */
export const UsualCard = forwardRef<SlideBarHandle, UsualCardProps>(
  function UsualCard(
    {
      supplierName,
      currency,
      items,
      coverHours,
      rhythm,
      now = Date.now(),
      onCoverHours,
      saving,
      onReorder,
      afterReorder,
    },
    slideRef
  ) {
    const reorder = usualReorder(items);
    const due = rhythmLine(rhythm, now);
    const ready = reorder.lines.length > 0 && !saving;
    // the hours the server learned from the calendar between paid orders, when it goes by those
    const learned =
      rhythm?.basis === "chair_hours" &&
      rhythm.coverFrom === "learned" &&
      rhythm.coverHours
        ? rhythm.coverHours
        : null;
    return (
      <Card className="tf-sup-again" aria-labelledby="tf-sup-usual-title">
        <div className="tf-sup-head">
          <h2 className="tf-h" id="tf-sup-usual-title">
            Your usual
          </h2>
          <p className="tf-cap">
            Saved on your account, at today’s prices from {supplierName}
          </p>
        </div>
        {due ? (
          <p className="tf-sub" role="status">
            {due}
          </p>
        ) : null}
        <ul className="tf-sup-again-lines" aria-label="Your usual order">
          {items.map(item => {
            const option = optionLabel(item.variantTitle);
            return (
              <li key={item.variantId}>
                <span className="tf-grow">
                  <span className="tf-sup-order-line-name">
                    {item.quantity} × {item.title}
                  </span>
                  {option ? (
                    <span className="tf-cap tf-sup-block">{option}</span>
                  ) : null}
                  {!item.available ? (
                    <span className="tf-cap tf-sup-block">
                      Sold out, left out of a reorder
                    </span>
                  ) : null}
                </span>
                <span className="tf-cap">
                  {supplyMoney(item.priceCents * item.quantity, currency)}
                </span>
              </li>
            );
          })}
        </ul>
        <div className="tf-sup-ship">
          <h3 className="tf-over">Lasts about</h3>
          <Chips
            label="How many chair hours your usual order lasts"
            scroll
            value={coverHours ?? 0}
            onChange={v => {
              if (v === null || saving) return;
              void onCoverHours(v === 0 ? null : v);
            }}
            options={[
              ...COVER_HOURS.map(h => ({ value: h, label: `${h} h` })),
              { value: 0, label: "Not sure" },
            ]}
          />
          <p className="tf-cap">
            {coverHours
              ? `The reorder date follows the chair hours in your calendar: about ${plural(coverHours, "hour")} per order.`
              : learned
                ? `Going by the ${plural(learned, "chair hour")} your orders have lasted. Say how many it lasts to set it yourself.`
                : "Say how many chair hours it lasts and the reorder date follows your calendar. Until then it goes by the gaps between your paid orders."}
          </p>
        </div>
        <SlideBar
          ref={slideRef}
          label={
            reorder.lines.length
              ? `Slide to reorder your usual, ${supplyMoney(reorder.subtotalCents, currency)}`
              : "Nothing in your usual is in stock"
          }
          busyLabel="Checking stock and prices"
          doneLabel="Ready to pay"
          disabled={!ready}
          onConfirm={onReorder}
          after={afterReorder}
          hint={
            reorder.lines.length
              ? `${plural(reorder.count, "item")} at today’s prices, before delivery and the fee.${reorder.left ? ` ${plural(reorder.left, "line")} sold out ${reorder.left === 1 ? "is" : "are"} left out.` : ""}${reorder.fewer ? ` ${plural(reorder.fewer, "line")} ${reorder.fewer === 1 ? "is" : "are"} brought down to what ${supplierName} has.` : ""} Opens secure checkout with the final total: nothing is paid until you confirm there.`
              : `${supplierName} has none of these in stock right now.`
          }
        />
      </Card>
    );
  }
);
