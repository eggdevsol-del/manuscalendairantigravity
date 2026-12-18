import { useState } from "react";
import { Button, Chips, KV } from "../controls";
import { FillBar } from "../FillBar";
import { Money } from "../Figure";
import { FlowSheet, SheetFoot } from "../Sheet";
import { ItemArt } from "./parts";
import {
  SHEET_MAX,
  barMax,
  optionLabel,
  stockCap,
  supplyMoney,
  type SupplyProduct,
  type SupplyVariant,
} from "./supplyData";

export interface ProductSheetProps {
  /** Each option's `exact` says whether its stock is a real count or only "available". */
  product: SupplyProduct | null;
  /** The option to open on, such as the tray line it was opened from. */
  variantId?: number | null;
  supplierName: string;
  /**
   * True when the supplier runs its own store here, so each paid order is sent to them and they
   * confirm quantities. Otherwise nobody confirms an order, so an available-only option says so.
   */
  passesOrders?: boolean;
  currency: string;
  inTray: (variantId: number) => number;
  /** Set an option's quantity in the tray; 0 takes it out. */
  onSet: (variant: SupplyVariant, quantity: number) => void;
  onClose: () => void;
}

/** One product: its options, the quantity on a fill bar with the total as it moves, and the tray. */
export function ProductSheet(props: ProductSheetProps) {
  return (
    <FlowSheet
      open={!!props.product}
      onClose={() => props.onClose()}
      title={props.product?.title}
      className="tf-sup-sheet"
    >
      {props.product ? (
        <ProductBody
          key={`${props.product.id}:${props.variantId ?? ""}`}
          {...props}
          product={props.product}
        />
      ) : null}
    </FlowSheet>
  );
}

function ProductBody({
  product,
  variantId,
  supplierName,
  passesOrders = false,
  currency,
  inTray,
  onSet,
  onClose,
}: ProductSheetProps & { product: SupplyProduct }) {
  const first =
    product.variants.find(v => v.id === variantId) ??
    product.variants.find(v => inTray(v.id) > 0) ??
    product.variants.find(v => v.stock > 0) ??
    product.variants[0];
  const [chosen, setChosen] = useState(first?.id);
  const variant = product.variants.find(v => v.id === chosen) ?? first;
  const held = variant ? inTray(variant.id) : 0;
  const stock = variant ? Math.max(0, variant.stock) : 0;
  const exact = !!variant?.exact;
  // Only an exact count limits the stepper; an option that is just available runs to the sheet's length.
  const max = barMax(variant ? stockCap(variant) : 0, held, SHEET_MAX);
  const [picked, setPicked] = useState<Record<number, number>>({});
  const qty = variant
    ? Math.min(Math.max(1, picked[variant.id] ?? (held || 1)), Math.max(1, max))
    : 1;
  const [shown, setShown] = useState<number | null>(null);
  const price = variant?.priceCents ?? 0;
  const m = (c: number) => supplyMoney(c, currency);
  const soldOut = !variant || stock <= 0;
  const option = optionLabel(variant?.name);

  return (
    <div className="tf-stack tf-sup-product">
      <div className="tf-sup-product-hero">
        <ItemArt imageUrl={product.imageUrl} size={148} />
        <p className="tf-sub">
          {[product.category?.trim(), `from ${supplierName}`]
            .filter(Boolean)
            .join(", ")}
        </p>
      </div>

      {product.variants.length > 1 ? (
        <div className="tf-stack tf-stack--tight">
          <h3 className="tf-over">Option</h3>
          <Chips
            label="Option"
            value={variant?.id ?? null}
            onChange={v => {
              if (v === null) return;
              setChosen(v);
              setShown(null);
            }}
            options={product.variants.map(v => ({
              value: v.id,
              label: optionLabel(v.name) || "Standard",
              sub: v.stock <= 0 ? "Sold out" : m(v.priceCents),
              disabled: v.stock <= 0 && inTray(v.id) <= 0,
            }))}
          />
        </div>
      ) : null}

      <div className="tf-stack tf-stack--tight tf-sup-product-qty">
        <h3 className="tf-over">Quantity</h3>
        <FillBar
          label="Quantity"
          hideLabel
          steps
          value={qty}
          min={1}
          max={Math.max(1, max)}
          disabled={soldOut || max <= 1}
          disabledText={soldOut ? "Sold out" : "× 1"}
          format={v => `× ${v}`}
          onInput={setShown}
          onChange={v => {
            setShown(null);
            if (variant) setPicked(p => ({ ...p, [variant.id]: v }));
          }}
        />
        <KV
          total
          className="tf-sup-product-total"
          label={`${shown ?? qty} × ${m(price)}`}
          value={<Money cents={price * (shown ?? qty)} format={m} />}
        />
      </div>

      <p className="tf-cap">
        {soldOut
          ? `${supplierName} has this option sold out.`
          : exact
            ? `${stock} left at ${supplierName}.${held ? ` ${held} in your tray now.` : ""}`
            : `In stock at ${supplierName}. ${
                passesOrders
                  ? `${supplierName} confirms quantities when they receive the order.`
                  : `${supplierName} doesn't share how many they hold, so check large quantities with them.`
              }${held ? ` ${held} in your tray now.` : ""}`}
      </p>

      <SheetFoot className="tf-sup-product-foot">
        <Button
          kind="primary"
          big
          block
          disabled={soldOut}
          onClick={() => {
            if (variant && held !== qty) onSet(variant, qty);
            onClose();
          }}
        >
          {soldOut
            ? "Sold out"
            : held
              ? held === qty
                ? `Keep ${held} in your tray`
                : `Change to ${qty} in your tray`
              : `Add ${qty} to your tray, ${m(price * qty)}`}
        </Button>
        {held > 0 && variant ? (
          <Button
            kind="quiet"
            block
            onClick={() => {
              onSet(variant, 0);
              onClose();
            }}
          >
            Take {option ? `the ${option}` : "it"} out of your tray
          </Button>
        ) : null}
      </SheetFoot>
    </div>
  );
}
