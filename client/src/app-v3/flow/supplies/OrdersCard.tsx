import { useId, useState } from "react";
import { usePractice } from "@/features/practice/PracticeContext";
import { trpc } from "@/lib/trpc";
import { Button, Card, KV, StatusLine, Steps, Toggle } from "../controls";
import { Icon } from "../icons";
import { cx } from "../cx";
import { ItemArt } from "./parts";
import {
  canEmailOrder,
  canMarkArrived,
  countOf,
  dayText,
  optionLabel,
  orderState,
  plural,
  supplyMoney,
  trackingHref,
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

/** The artist's switch for emailing paid orders to suppliers, as the server stores it (off unless 1). */
const emailSwitchOf = (value: unknown) => value === true || Number(value) === 1;

/**
 * Past supply orders, newest first, each opening in place: its items, the three cost lines it was
 * charged and where it is. Only what the server records is shown: checkout started, paid, with the
 * supplier, shipped (with the tracking their store gave), delivered, failed or refunded. An arrival date
 * is shown only when the supplier gave one.
 *
 * A paid order can be marked Arrived, and a recent one from a supplier not yet emailed can be emailed
 * to them once, after the artist confirms what the supplier will get. The card ends with the artist's
 * switch for emailing paid orders to suppliers automatically (artistSettings.emailSupplierOrders, off
 * until they turn it on); it shows with no orders too, so the first order can go automatically. In the
 * practice preview the two order actions are left out: they would reach a real supplier.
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
  const practice = usePractice();
  const utils = trpc.useUtils();
  const settings = trpc.artistSettings.get.useQuery();
  const saveSettings = trpc.artistSettings.upsert.useMutation();
  const sendOrder = trpc.supplierOrders.sendOrderToSupplier.useMutation();
  const markArrived =
    trpc.supplierOrders.markSupplierOrderDelivered.useMutation();
  const switchId = useId();
  // per order: the action running and what went wrong, in the server's words
  const [busy, setBusy] = useState<number | null>(null);
  const [sent, setSent] = useState<number[]>([]);
  // the order whose email the artist is confirming
  const [confirming, setConfirming] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [emailAsked, setEmailAsked] = useState<boolean | null>(null);
  const [emailError, setEmailError] = useState("");
  const row = settings.data as
    | { emailSupplierOrders?: number | null }
    | undefined;
  const emailOn = emailAsked ?? emailSwitchOf(row?.emailSupplierOrders);
  const refresh = () =>
    Promise.all([
      utils.supplierOrders.getSupplierOrders.invalidate(),
      utils.supplierOrders.getSupplierOrderStatus.invalidate(),
    ]);
  const act = async (
    order: SupplyOrder,
    run: () => Promise<unknown>,
    failed: string
  ) => {
    setBusy(order.id);
    setErrors(e => ({ ...e, [order.id]: "" }));
    try {
      await run();
      await refresh();
    } catch (error) {
      const message =
        error instanceof Error &&
        error.message &&
        !/internal/i.test(error.message)
          ? error.message
          : failed;
      setErrors(e => ({ ...e, [order.id]: message }));
    } finally {
      setBusy(null);
    }
  };
  const changeEmail = async (next: boolean) => {
    setEmailError("");
    setEmailAsked(next);
    try {
      await saveSettings.mutateAsync({ emailSupplierOrders: next ? 1 : 0 });
      await utils.artistSettings.get.invalidate();
    } catch {
      setEmailError("That did not save. Try again.");
    } finally {
      setEmailAsked(null);
    }
  };
  const emailOff = orders.some(o => o.supplierEmail === "off");
  const index = orders.findIndex(o => o.id === openId);
  const shown = all || index >= SHOWS ? orders : orders.slice(0, SHOWS);
  return (
    <Card className="tf-sup-orders" aria-labelledby="tf-sup-orders-title">
      <h2 className="tf-h" id="tf-sup-orders-title">
        {title}
      </h2>
      {orders.length ? null : <p className="tf-cap">No supply orders yet.</p>}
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
          const track = trackingHref(order);
          const canEmail =
            !practice && canEmailOrder(order, now) && !sent.includes(order.id);
          const asking = canEmail && confirming === order.id;
          const canArrive = !practice && canMarkArrived(order);
          const working = busy === order.id;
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
                      label="Booking fee"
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
                  {track || canEmail || canArrive ? (
                    <div className="tf-sup-order-actions">
                      {track ? (
                        <a
                          className="tf-btn tf-btn--block"
                          href={track}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <Icon name="truck" size={20} />
                          Track
                          {order.trackingCompany
                            ? ` with ${order.trackingCompany}`
                            : " this order"}
                        </a>
                      ) : null}
                      {canEmail && !asking ? (
                        <Button
                          block
                          icon="send"
                          disabled={working}
                          onClick={() => setConfirming(order.id)}
                        >
                          Email this order to {supplier}
                        </Button>
                      ) : null}
                      {asking ? (
                        <div
                          role="group"
                          aria-labelledby={`${detailId}-confirm`}
                          className="tf-sup-order-actions"
                        >
                          <p className="tf-cap" id={`${detailId}-confirm`}>
                            Email this order to {supplier}? They get the items,
                            your name, email and delivery address. No prices or
                            card details.
                          </p>
                          <Button
                            block
                            icon="send"
                            disabled={working}
                            onClick={() =>
                              void act(
                                order,
                                async () => {
                                  await sendOrder.mutateAsync({
                                    orderId: order.id,
                                  });
                                  setSent(ids => [...ids, order.id]);
                                  setConfirming(null);
                                },
                                `The order was not sent to ${supplier}. Try again.`
                              )
                            }
                          >
                            Send to {supplier}
                          </Button>
                          <Button
                            block
                            kind="quiet"
                            disabled={working}
                            onClick={() => setConfirming(null)}
                          >
                            Not now
                          </Button>
                        </div>
                      ) : null}
                      {canArrive ? (
                        <Button
                          block
                          kind="quiet"
                          icon="check"
                          disabled={working}
                          onClick={() =>
                            void act(
                              order,
                              () =>
                                markArrived.mutateAsync({ orderId: order.id }),
                              "That did not save. Try again."
                            )
                          }
                        >
                          Arrived
                        </Button>
                      ) : null}
                      {sent.includes(order.id) ? (
                        <p className="tf-cap" role="status">
                          Sending this order to {supplier} by email.
                        </p>
                      ) : null}
                      {errors[order.id] ? (
                        <p className="tf-cap tf-sup-note" role="alert">
                          {errors[order.id]}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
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
      {row ? (
        <div className="tf-line tf-line--between tf-line--top">
          <span className="tf-grow">
            <span className="tf-row-title" id={switchId}>
              Send paid orders to suppliers by email
            </span>
            <span className="tf-cap tf-sup-block">
              {emailOn
                ? "On: Tattoi emails suppliers the orders you pay for. "
                : "Off: only suppliers with a Tattoi account are emailed. You tell the others about each order, or email one from it. "}
              Your name, email and delivery address go only to the supplier you
              paid.
              {emailOff
                ? " Tattoi cannot send email right now, so tell your suppliers about new orders yourself."
                : ""}
            </span>
            {emailError ? (
              <span className="tf-cap tf-sup-block" role="alert">
                {emailError}
              </span>
            ) : null}
          </span>
          <Toggle
            checked={emailOn}
            labelledBy={switchId}
            disabled={emailAsked !== null}
            onChange={next => void changeEmail(next)}
          />
        </div>
      ) : null}
    </Card>
  );
}
