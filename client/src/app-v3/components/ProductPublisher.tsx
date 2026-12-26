import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { money } from "@/features/workspace/bookingPresentation";
import {
  BOOKING_FEE_MINIMUM,
  BOOKING_FEE_PERCENT,
  SUPPLIER_FEE_PERCENT,
} from "@shared/feeWords";
import { Action, Section } from "../design/primitives";
import { stockOf, type ShelfProduct } from "./StoreParts";

type Product = ShelfProduct & {
  shippingCents: number;
  fulfillmentType: string;
};
const PAGE = 50;
/** The most the server changes at once. */
const AT_ONCE = 500;

/** Choosing which hidden products go on sale, with one delivery choice for them all. */
export function ProductPublisher({
  products,
  currency,
  onChanged,
}: {
  products: Product[];
  currency: string;
  onChanged: () => void;
}) {
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const [delivery, setDelivery] = useState<"" | "own" | "price" | "free">("");
  const [price, setPrice] = useState("");
  const [stock, setStock] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState<{
    changed: number;
    problems: { id: number; title: string; reason: string }[];
  }>();
  const uncounted = trpc.catalogue.needsCount.useQuery();
  const update = trpc.catalogue.updateProducts.useMutation();
  const hidden = products.filter(product => !product.isActive);
  const chosen = hidden.filter(product => picked.has(product.id));
  const waiting = new Set(uncounted.data || []);
  const needsStock = chosen.some(product => waiting.has(product.id));
  const delivers = (product: Product) =>
    ["delivery", "both"].includes(product.fulfillmentType);
  const needsDelivery = chosen.some(delivers);
  const all = chosen.length === hidden.length;
  if (!hidden.length && !outcome) return null;

  const publish = async () => {
    setBusy(true);
    setError("");
    const total: NonNullable<typeof outcome> = { changed: 0, problems: [] };
    try {
      for (let at = 0; at < chosen.length; at += AT_ONCE) {
        const result = await update.mutateAsync({
          ids: chosen.slice(at, at + AT_ONCE).map(product => product.id),
          live: true,
          ...(needsDelivery && delivery === "price"
            ? { delivery: { priceCents: Math.round(Number(price) * 100) } }
            : needsDelivery && delivery === "free"
              ? { delivery: { free: true as const } }
              : {}),
          ...(needsStock ? { stockEach: Number(stock) } : {}),
        });
        total.changed += result.changed;
        total.problems.push(...result.problems);
      }
      setPicked(new Set(total.problems.map(problem => problem.id)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOutcome(total);
      setBusy(false);
      void uncounted.refetch();
      onChanged();
    }
  };

  return (
    <Section title="Choose what to sell">
      {!!hidden.length && (
        <form
          className="v3-form"
          onSubmit={e => {
            e.preventDefault();
            if (chosen.length && !busy) void publish();
          }}
        >
          <fieldset disabled={busy}>
            <p>
              {hidden.length === 1
                ? "1 product is hidden."
                : `${hidden.length} products are hidden.`}{" "}
              Tick the ones to put on sale.
            </p>
            <div className="v3-check-list">
              <label>
                <input
                  type="checkbox"
                  checked={all}
                  onChange={() =>
                    setPicked(new Set(all ? [] : hidden.map(p => p.id)))
                  }
                />
                All {hidden.length}
              </label>
              {hidden.slice(0, shown).map(product => (
                <label key={product.id}>
                  <input
                    type="checkbox"
                    checked={picked.has(product.id)}
                    onChange={() =>
                      setPicked(current => {
                        const next = new Set(current);
                        if (!next.delete(product.id)) next.add(product.id);
                        return next;
                      })
                    }
                  />
                  <span>
                    {product.title}
                    <br />
                    <small>
                      {money(product.priceCents, currency)} ·{" "}
                      {waiting.has(product.id)
                        ? "stock not counted yet"
                        : `${stockOf(product)} in stock`}
                      {delivers(product)
                        ? product.shippingCents
                          ? ` · ${money(product.shippingCents, currency)} delivery each`
                          : " · no delivery price"
                        : ""}
                    </small>
                  </span>
                </label>
              ))}
            </div>
            {hidden.length > shown && (
              <Action tone="quiet" onClick={() => setShown(shown + PAGE)}>
                Show more
              </Action>
            )}
            {!!chosen.length && (
              <>
                {needsDelivery && (
                  <label>
                    Delivery
                    <select
                      required
                      value={delivery}
                      onChange={e =>
                        setDelivery(e.target.value as typeof delivery)
                      }
                    >
                      <option value="">Choose one</option>
                      <option value="price">One price for each item</option>
                      <option value="free">Free delivery</option>
                      {chosen.some(p => delivers(p) && p.shippingCents > 0) && (
                        <option value="own">Keep the prices already set</option>
                      )}
                    </select>
                  </label>
                )}
                {needsDelivery && delivery === "price" && (
                  <label>
                    Delivery price for each item · {currency}
                    <input
                      type="number"
                      inputMode="decimal"
                      required
                      min="0.01"
                      step="0.01"
                      value={price}
                      onChange={e => setPrice(e.target.value)}
                    />
                    <small>
                      It is charged for every item. Two items cost it twice.
                    </small>
                  </label>
                )}
                {needsStock && (
                  <label>
                    How many of each do you have?
                    <input
                      type="number"
                      inputMode="numeric"
                      required
                      min="1"
                      max="1000000"
                      step="1"
                      value={stock}
                      onChange={e => setStock(e.target.value)}
                    />
                    <small>
                      Your store said these are in stock, but not how many. This
                      is used only for them. You can change each one later.
                    </small>
                  </label>
                )}
                <p className="v3-muted">
                  Tattoi keeps a {SUPPLIER_FEE_PERCENT} Supplier fee from each
                  sale, worked out on products plus delivery. The buyer also
                  pays a {BOOKING_FEE_PERCENT} Booking fee, at least{" "}
                  {BOOKING_FEE_MINIMUM}.
                </p>
                <Action type="submit" disabled={busy || uncounted.isLoading}>
                  {busy
                    ? "Putting them on sale…"
                    : `Put ${chosen.length} on sale`}
                </Action>
              </>
            )}
          </fieldset>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {outcome && (
        <div role="status">
          {!!outcome.changed && (
            <p>
              {outcome.changed === 1
                ? "1 product is ready to sell."
                : `${outcome.changed} products are ready to sell.`}{" "}
              Artists see them while your store is published.
            </p>
          )}
          {!!outcome.problems.length && (
            <>
              <p>Not on sale yet:</p>
              <ul>
                {outcome.problems.slice(0, 20).map(problem => (
                  <li key={problem.id}>
                    {problem.title}: {problem.reason}
                  </li>
                ))}
              </ul>
              {outcome.problems.length > 20 && (
                <p>And {outcome.problems.length - 20} more.</p>
              )}
            </>
          )}
        </div>
      )}
    </Section>
  );
}
