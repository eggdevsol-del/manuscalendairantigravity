import { forwardRef, useState } from "react";
import { Button, Card, Chips, KV } from "../controls";
import { FillBar } from "../FillBar";
import { Money } from "../Figure";
import { SlideBar, type SlideBarHandle, type SlideResult } from "../SlideBar";
import { cx } from "../cx";
import { Dash, DeliveryBar, ItemArt } from "./parts";
import {
  barMax,
  countOf,
  deliveryText,
  eligibleRates,
  feeLabel,
  plural,
  subtotalOf,
  supplyCosts,
  supplyMoney,
  type Rate,
  type TrayLine,
} from "./supplyData";

export interface TrayCardProps {
  supplierName: string;
  /** The supplier's currency: every price in the tray is in it. */
  currency: string;
  /** Where the tray came from, said only when it is true. */
  caption: string;
  lines: TrayLine[];
  rates: Rate[] | null;
  /** False when the supplier set up no delivery zones: delivery is free. Null while unknown. */
  hasZones?: boolean | null;
  /** False when the supplier's zones don't reach the artist's country. Null while unknown. */
  shipsToCountry?: boolean | null;
  /** The artist's business country, as checkout reads it: "AU". */
  artistCountry?: string | null;
  ratesLoading: boolean;
  ratesError: boolean;
  onRetryRates: () => void;
  /** The currency checkout charges in: the artist's, from their business country. */
  artistCurrency: string | null;
  shipping: string | null;
  onShipping: (name: string) => void;
  onQuantity: (variantId: number, quantity: number) => void;
  onOpen: (productId: number, variantId: number) => void;
  /** Creates the checkout. Resolves once the server has priced it; payment happens in the sheet it opens. */
  onCheckout: (shippingRateName: string | undefined) => Promise<SlideResult>;
  /** Runs once the slide has gone through: open the checkout here. */
  afterCheckout: () => void;
  /**
   * "Make this my usual": saves the lines in this order as the artist's usual order with the supplier.
   * Left out, the button is not shown.
   */
  onMakeUsual?: () => Promise<unknown> | void;
  /** The tray already holds exactly the usual order. */
  isUsual?: boolean;
  /** True while the usual order is being saved. */
  savingUsual?: boolean;
}

/**
 * The tray: each line with its quantity on a fill bar and its total as it moves, the supplier's
 * free-delivery progress where they have a threshold, every cost before checkout, and the slide that
 * opens the secure checkout. The slide never pays: payment is confirmed in the checkout it opens.
 */
export const TrayCard = forwardRef<SlideBarHandle, TrayCardProps>(
  function TrayCard(props, slideRef) {
    const {
      supplierName,
      currency,
      caption,
      lines,
      rates,
      hasZones,
      shipsToCountry,
      artistCountry,
      ratesLoading,
      ratesError,
      onRetryRates,
      artistCurrency,
      shipping,
      onShipping,
      onQuantity,
      onOpen,
      onCheckout,
      afterCheckout,
      onMakeUsual,
      isUsual,
      savingUsual,
    } = props;
    // the quantities a finger is moving, so every figure follows before the tray hears on release
    const [draft, setDraft] = useState<Record<number, number>>({});
    const live = lines.map(l => ({
      ...l,
      quantity: draft[l.variantId] ?? l.quantity,
    }));
    const count = countOf(live);
    const subtotal = subtotalOf(live);
    const costs = supplyCosts({
      subtotalCents: subtotal,
      rates,
      chosen: shipping,
      supplierCurrency: currency,
      artistCurrency,
      hasZones,
      shipsToCountry,
    });
    const noZones = hasZones === false;
    const notShipping = costs.notShipping;
    const eligible =
      rates && !noZones && !notShipping ? eligibleRates(rates, subtotal) : [];
    const m = (cents: number) => supplyMoney(cents, currency);
    const empty = !subtotal;
    // The supplier ships here, but none of their rates takes an order of this size: checkout would refuse it.
    const noRate =
      !empty && !noZones && !notShipping && !!rates?.length && !eligible.length;
    const ready =
      !empty && !ratesLoading && !ratesError && !noRate && !notShipping;
    const country = artistCountry || "your country";
    // "Free delivery" only when checkout will charge nothing: no zones, or the rate it starts on is free.
    const freeDeliveryNow =
      !empty && (noZones || (!!costs.rate && costs.rate.priceCents === 0));
    const total = costs.totalCents;

    return (
      <Card className="tf-sup-tray" aria-labelledby="tf-sup-tray-title">
        <div className="tf-sup-head">
          <h2 className="tf-h" id="tf-sup-tray-title">
            Your tray
          </h2>
          <p className="tf-cap">{caption}</p>
        </div>

        <ul className="tf-sup-lines">
          {live.map(l => {
            const name = `${l.title}${l.option ? `, ${l.option}` : ""}`;
            // the bar is given the tray's quantity, not the one being dragged, so it can tell a change
            const held =
              lines.find(x => x.variantId === l.variantId)?.quantity ?? 0;
            const max = barMax(l.stock, held);
            return (
              <li
                key={l.variantId}
                className={cx("tf-sup-line", !l.quantity && "is-out")}
              >
                <button
                  type="button"
                  className="tf-sup-line-open"
                  aria-label={`${name}. Open product`}
                  onClick={() => onOpen(l.productId, l.variantId)}
                >
                  <ItemArt imageUrl={l.imageUrl} size={52} />
                </button>
                <div className="tf-sup-line-main">
                  <div className="tf-sup-line-top">
                    <span className="tf-sup-line-name">
                      {l.title}
                      {l.option ? (
                        <span className="tf-sup-line-opt">{l.option}</span>
                      ) : null}
                    </span>
                    <span className="tf-sup-line-total">
                      {l.quantity ? (
                        <Money cents={l.priceCents * l.quantity} format={m} />
                      ) : (
                        <Dash />
                      )}
                    </span>
                  </div>
                  <FillBar
                    label={`${name}, quantity`}
                    hideLabel
                    slim
                    value={held}
                    min={0}
                    max={Math.max(1, max)}
                    disabled={max < 1}
                    disabledText="Sold out"
                    format={v => (v ? `× ${v}` : "Not in this order")}
                    onInput={v => setDraft(d => ({ ...d, [l.variantId]: v }))}
                    onChange={v => {
                      setDraft(d => {
                        const next = { ...d };
                        delete next[l.variantId];
                        return next;
                      });
                      onQuantity(l.variantId, v);
                    }}
                  />
                  <p className="tf-cap tf-sup-line-stock">
                    {l.exact && l.quantity > 0 && l.quantity >= l.stock
                      ? `All ${l.stock} ${supplierName} has are in your tray.`
                      : l.stockText}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>

        {costs.free && costs.free.min > 0 ? (
          <DeliveryBar
            text={deliveryText(costs.free, subtotal, currency)}
            share={
              empty ? 0 : (costs.free.min - costs.free.short) / costs.free.min
            }
            free={!empty && costs.free.short <= 0}
            empty={empty}
          />
        ) : null}

        {eligible.length > 1 ? (
          <div className="tf-sup-ship">
            <h3 className="tf-over">Shipping</h3>
            <Chips
              label="Shipping"
              scroll
              value={costs.rate?.name ?? null}
              onChange={v => v && onShipping(v)}
              options={eligible.map(r => ({
                value: r.name,
                label: r.name,
                sub: r.priceCents ? m(r.priceCents) : "Free",
              }))}
            />
          </div>
        ) : null}

        {ratesError ? (
          <div className="tf-sup-note" role="alert">
            <p className="tf-sub">
              Shipping for {supplierName} could not be loaded.
            </p>
            <Button small onClick={onRetryRates}>
              Try again
            </Button>
          </div>
        ) : null}

        {notShipping && !empty ? (
          <p className="tf-sup-note tf-sub" role="status">
            {supplierName} doesn’t ship to {country}. Their delivery zones don’t
            reach your business address.
          </p>
        ) : null}

        {noRate ? (
          <p className="tf-sup-note tf-sub" role="status">
            None of {supplierName}’s shipping rates covers an order of this
            size. Change the quantities to check out.
          </p>
        ) : null}

        <div className="tf-sup-costs">
          <KV
            label="Products"
            value={empty ? <Dash /> : <Money cents={subtotal} format={m} />}
          />
          <KV
            label={
              costs.rate && eligible.length === 1
                ? `Shipping, ${costs.rate.name}`
                : "Shipping"
            }
            value={
              empty ? (
                <Dash />
              ) : notShipping ? (
                `Doesn’t ship to ${artistCountry || "you"}`
              ) : noRate ? (
                "No rate for this order"
              ) : freeDeliveryNow ? (
                <span className="tf-sup-free">Free delivery</span>
              ) : costs.shippingCents === null ? (
                ratesLoading ? (
                  "Loading"
                ) : (
                  "At checkout"
                )
              ) : (
                <Money cents={costs.shippingCents} format={m} />
              )
            }
          />
          <KV
            label={feeLabel(artistCurrency || currency)}
            value={
              empty ? (
                <Dash />
              ) : costs.feeCents === null ? (
                "At checkout"
              ) : (
                <Money cents={costs.feeCents} format={m} />
              )
            }
          />
          <KV
            total
            label={
              total === null && !empty
                ? noRate || notShipping
                  ? "Products and fee"
                  : "Total so far"
                : "Total"
            }
            value={
              empty ? (
                <Dash />
              ) : (
                <Money
                  cents={
                    total ??
                    subtotal +
                      (costs.shippingCents ?? 0) +
                      (costs.feeCents ?? 0)
                  }
                  format={m}
                />
              )
            }
          />
          {costs.converted && !empty ? (
            <p className="tf-cap">
              {supplierName} prices in {currency.toUpperCase()}. Checkout
              converts them to {artistCurrency?.toUpperCase()} at that day’s
              rate and works the fee out on the converted amount.
            </p>
          ) : total === null &&
            !empty &&
            !ratesLoading &&
            !noRate &&
            !notShipping ? (
            <p className="tf-cap">
              Shipping is worked out at checkout, before you pay.
            </p>
          ) : null}
        </div>

        {onMakeUsual && !empty ? (
          isUsual ? (
            <p className="tf-cap tf-sup-usual-note" role="status">
              This tray is your usual order.
            </p>
          ) : (
            <Button
              kind="quiet"
              block
              icon="check"
              disabled={savingUsual}
              onClick={() => void onMakeUsual()}
            >
              {savingUsual ? "Saving your usual" : "Make this my usual"}
            </Button>
          )
        ) : null}

        <SlideBar
          ref={slideRef}
          label={
            empty
              ? "Nothing in your tray yet"
              : total !== null
                ? `Slide to check out, ${supplyMoney(total, currency)}`
                : "Slide to check out"
          }
          busyLabel="Checking stock and prices"
          doneLabel="Ready to pay"
          disabled={!ready}
          onConfirm={() => onCheckout(costs.rate?.name)}
          after={afterCheckout}
          hint={
            empty
              ? "Drag a quantity up first."
              : notShipping
                ? `${supplierName} doesn’t ship to ${country}, so checkout can’t open.`
                : noRate
                  ? "Checkout opens once a shipping rate covers this order."
                  : `${plural(count, "item")} from ${supplierName}. Opens secure checkout with the final total: nothing is paid until you confirm there.`
          }
        />
      </Card>
    );
  }
);
