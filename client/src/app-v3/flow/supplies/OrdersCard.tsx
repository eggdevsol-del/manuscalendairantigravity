import { useState } from "react";
import { Button, Card, KV, StatusLine, Steps } from "../controls";
import { Icon } from "../icons";
import { cx } from "../cx";
import { ItemArt } from "./parts";
import {
  countOf,
  dayText,
  optionLabel,
  orderState,
  plural,
  supplyMoney,
  type SupplyOrder,
} from "./supplyData";

/** The orders a card shows before it offers the rest. */
const SHOWS = 5;

export interface OrdersCardProps {
  orders: SupplyOrder[];
  title?: string;
  /** Name the supplier on each row: off on a supplier's own page. */
  showSupplier?: boolean;
  /** The order to open with, from a link such as /supply-orders?order=12. */
  openId?: number | null;
  /** List every order at once rather than the newest five. */
  showAll?: boolean;
  /** A photo for an ordered item, where today's catalogue still sells it. */
  photo?: (item: SupplyOrder["items"][number]) => string | null | undefined;
  /**
   * Order again: on a supplier's page this fills the tray in place; elsewhere it is a link to that
   * supplier's page, which fills it.
   */
  onOrderAgain?: (order: SupplyOrder) => void;
  now?: number;
}

/**
 * Past supply orders, newest first, each opening in place: its items, the three cost lines it was
 * charged and where it is. Only what the server records is shown: checkout started, paid, sent to a
 * supplier's own store, failed or refunded. Tattoi is not told when an order ships or arrives.
 */
export function OrdersCard({
  orders,
  title = "Orders",
  showSupplier = true,
  openId = null,
  showAll = false,
  photo,
  onOrderAgain,
  now = Date.now(),
}: OrdersCardProps) {
  const [open, setOpen] = useState<number | null>(openId);
  const [all, setAll] = useState(showAll);
  const index = orders.findIndex(o => o.id === openId);
  const shown = all || index >= SHOWS ? orders : orders.slice(0, SHOWS);
  return (
    <Card className="tf-sup-orders" aria-labelledby="tf-sup-orders-title">
      <h2 className="tf-h" id="tf-sup-orders-title">
        {title}
      </h2>
      <ul className="tf-sup-order-list">
        {shown.map(order => {
          const state = orderState(order);
          const isOpen = open === order.id;
          const supplier = order.supplier?.name || "Supplier";
          const items = countOf(order.items);
          const detailId = `tf-sup-order-${order.id}`;
          const canAgain =
            order.status === "paid" &&
            order.supplier?.isActive !== 0 &&
            !order.supplier?.merchantId;
          return (
            <li
              key={order.id}
              className={cx("tf-sup-order", isOpen && "is-open")}
            >
              <button
                type="button"
                className="tf-sup-order-row"
                aria-expanded={isOpen}
                aria-controls={detailId}
                onClick={() => setOpen(isOpen ? null : order.id)}
              >
                <span className="tf-row-main">
                  <span className="tf-row-title">
                    {dayText(order.createdAt, now)}
                  </span>
                  <span className="tf-row-sub">
                    {showSupplier ? `${supplier}, ` : ""}
                    {plural(items, "item")},{" "}
                    {supplyMoney(order.totalCents, order.currency)}
                  </span>
                </span>
                <StatusLine tone={state.tone} className="tf-sup-order-status">
                  {state.label}
                </StatusLine>
                <Icon name="down" size={18} className="tf-sup-chev" />
              </button>
              {isOpen ? (
                <div className="tf-sup-order-detail" id={detailId}>
                  <p className="tf-cap">
                    Order #{order.id}
                    {showSupplier ? ` from ${supplier}` : ""}. {state.detail}
                  </p>
                  {state.steps && state.step !== null ? (
                    <Steps
                      labels={state.steps}
                      current={state.step}
                      label={`Order #${order.id} progress`}
                    />
                  ) : null}
                  <ul className="tf-sup-order-lines">
                    {order.items.map((item, i) => (
                      <li key={item.id ?? i} className="tf-sup-order-line">
                        <ItemArt imageUrl={photo?.(item)} size={36} />
                        <span className="tf-grow">
                          <span className="tf-sup-order-line-name">
                            {item.quantity} × {item.productTitle}
                          </span>
                          {optionLabel(item.variantTitle) ? (
                            <span className="tf-cap tf-sup-block">
                              {optionLabel(item.variantTitle)}
                            </span>
                          ) : null}
                        </span>
                        <span className="tf-num">
                          {supplyMoney(
                            item.priceCents * item.quantity,
                            order.currency
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="tf-sup-order-costs">
                    <KV
                      label="Products"
                      value={supplyMoney(order.subtotalCents, order.currency)}
                    />
                    <KV
                      label="Shipping"
                      value={
                        order.shippingCents
                          ? supplyMoney(order.shippingCents, order.currency)
                          : "Free"
                      }
                    />
                    <KV
                      label="Platform fee"
                      value={supplyMoney(
                        order.platformFeeCents,
                        order.currency
                      )}
                    />
                    <KV
                      total
                      label={
                        order.status === "paid" ? "Total paid" : "Order total"
                      }
                      value={supplyMoney(order.totalCents, order.currency)}
                    />
                  </div>
                  {canAgain || order.supplier?.contactEmail ? (
                    <div className="tf-sup-order-actions">
                      {canAgain ? (
                        onOrderAgain ? (
                          <Button
                            block
                            icon="refund"
                            onClick={() => {
                              setOpen(null);
                              onOrderAgain(order);
                            }}
                          >
                            Order these again
                          </Button>
                        ) : (
                          <Button
                            block
                            icon="refund"
                            href={`/supplies?supplier=${order.supplierId}&reorder=${order.id}`}
                          >
                            Order these again
                          </Button>
                        )
                      ) : null}
                      {order.supplier?.contactEmail ? (
                        <a
                          className="tf-btn tf-btn--quiet tf-btn--block"
                          href={`mailto:${order.supplier.contactEmail}?subject=${encodeURIComponent(`Order #${order.id}`)}`}
                        >
                          Email {supplier}
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {shown.length < orders.length ? (
        <Button kind="quiet" block onClick={() => setAll(true)}>
          Show all {orders.length} orders
        </Button>
      ) : null}
    </Card>
  );
}
