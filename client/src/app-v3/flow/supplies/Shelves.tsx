import { useState } from "react";
import { Button, SectionLabel, TextField } from "../controls";
import { Icon } from "../icons";
import { cx } from "../cx";
import { ItemArt } from "./parts";
import { plural, supplyMoney } from "./supplyData";
import {
  priceFrom,
  shelvesOf,
  stockOf,
  type StoreProduct,
} from "../../design/supplyStore";

/** A shelf shows this many before it offers See all. */
const SHELF_SHOWS = 10;
/** A search or a single shelf lists this many at a time. */
const PAGE = 40;

export interface ShelvesProps {
  products: StoreProduct[];
  currency: string;
  supplierName: string;
  /** How many of a product are in the tray, across its options. */
  inTray: (product: StoreProduct) => number;
  onOpen: (product: StoreProduct) => void;
  /** "Reorder due in 4 days · 12 chair hours booked in the next 2 weeks", when there is a rhythm. */
  rhythmText?: string | null;
}

/**
 * The catalogue as shelves, one per category, each a row of tiles that scrolls sideways. A long shelf
 * offers See all; a search lists every match. A tile carries the tray's count for that product.
 */
export function Shelves({
  products,
  currency,
  supplierName,
  inTray,
  onOpen,
  rhythmText,
}: ShelvesProps) {
  const [search, setSearch] = useState("");
  // null shows every shelf; "" is the shelf of products without a category
  const [shelf, setShelf] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const words = search.trim().toLowerCase();
  const shelves = shelvesOf(products);
  const listed =
    words || shelf !== null
      ? products.filter(
          p =>
            p.title.toLowerCase().includes(words) &&
            (shelf === null || (p.category?.trim() || "") === shelf)
        )
      : null;
  const tile = (p: StoreProduct) => (
    <ShelfTile
      key={p.id}
      product={p}
      currency={currency}
      inTray={inTray(p)}
      onOpen={() => onOpen(p)}
    />
  );
  return (
    <section className="tf-sup-shelves" aria-labelledby="tf-sup-shelves">
      <SectionLabel id="tf-sup-shelves" trail={supplierName}>
        Shelves
      </SectionLabel>
      {rhythmText ? <p className="tf-cap tf-sup-rhythm">{rhythmText}</p> : null}
      {products.length > 8 ? (
        <TextField
          label={`Search ${supplierName}`}
          hideLabel
          type="search"
          placeholder={`Search ${plural(products.length, "product")}`}
          value={search}
          onChange={v => {
            setSearch(v);
            setLimit(PAGE);
          }}
        />
      ) : null}
      {!products.length ? (
        <p className="tf-sub tf-sup-empty">
          {supplierName} has no products listed yet.
        </p>
      ) : listed ? (
        <>
          <div className="tf-sup-list-head">
            <h3 className="tf-sup-cat">
              {words
                ? listed.length
                  ? plural(listed.length, "match", "matches")
                  : "No matches"
                : shelf || (shelves.length === 1 ? "Products" : "More")}
            </h3>
            {shelf !== null ? (
              <Button
                kind="quiet"
                small
                icon="back"
                onClick={() => {
                  setShelf(null);
                  setLimit(PAGE);
                }}
              >
                All shelves
              </Button>
            ) : null}
          </div>
          {!listed.length ? (
            <p className="tf-sub tf-sup-empty">
              Nothing here matches. Try another word.
            </p>
          ) : (
            <div className="tf-sup-grid">
              {listed.slice(0, limit).map(tile)}
            </div>
          )}
          {listed.length > limit ? (
            <Button block onClick={() => setLimit(n => n + PAGE)}>
              Show more, {listed.length - limit} to go
            </Button>
          ) : null}
        </>
      ) : (
        shelves.map(s => {
          const name = s.title || (shelves.length === 1 ? "Products" : "More");
          return (
            <section
              key={name}
              className="tf-sup-shelf"
              aria-label={`${name}, ${plural(s.products.length, "product")}`}
            >
              <div className="tf-sup-list-head">
                <h3 className="tf-sup-cat">{name}</h3>
                {s.products.length > 2 ? (
                  <Button
                    kind="quiet"
                    small
                    aria-label={`See all ${s.products.length} in ${name}`}
                    onClick={() => {
                      setShelf(s.title);
                      setLimit(PAGE);
                    }}
                  >
                    See all {s.products.length}
                  </Button>
                ) : null}
              </div>
              <div className="tf-hscroll tf-sup-row">
                {s.products.slice(0, SHELF_SHOWS).map(tile)}
              </div>
            </section>
          );
        })
      )}
    </section>
  );
}

function ShelfTile({
  product,
  currency,
  inTray,
  onOpen,
}: {
  product: StoreProduct;
  currency: string;
  inTray: number;
  onOpen: () => void;
}) {
  const varied = new Set(product.variants.map(v => v.priceCents)).size > 1;
  const price = `${varied ? "from " : ""}${supplyMoney(priceFrom(product), currency)}`;
  const soldOut = stockOf(product) <= 0;
  return (
    <button
      type="button"
      className={cx("tf-sup-tile", soldOut && "is-out")}
      aria-label={`${product.title}, ${soldOut ? "sold out" : price}${inTray ? `, ${inTray} in your tray` : ""}`}
      onClick={onOpen}
    >
      <span className="tf-sup-tile-art">
        <ItemArt imageUrl={product.imageUrl} size={96} fill />
        {inTray ? (
          <span className="tf-sup-badge">
            <Icon name="check" size={13} />
            Tray × {inTray}
          </span>
        ) : null}
      </span>
      <span className="tf-sup-tile-name">{product.title}</span>
      <span className="tf-sup-tile-price">{soldOut ? "Sold out" : price}</span>
    </button>
  );
}
