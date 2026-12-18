import { usePractice } from "@/features/practice/PracticeContext";
import { keepPreviousData } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, Redirect, useSearch } from "wouter";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { getAssetUrl } from "@/lib/assets";
import { DotsCheckout } from "@/components/ui/ssot/DotsCheckout";
import { SheetShell } from "@/components/ui/overlays/sheet-shell";
import { Action, Panel, Status } from "../design/primitives";
import { fromLastOrder } from "../design/supplyStore";
import { useChairDays } from "../components/SupplyStore";
import {
  Button,
  Card,
  Figure,
  FlowScreen,
  Icon,
  Row,
  TextField,
  TopBar,
  prefersReducedMotion,
  toast,
  undoPill,
  useNav,
  type SlideBarHandle,
} from "../flow";
import {
  InFlightCard,
  LoadState,
  OrderAgainCard,
  OrdersCard,
  ProductSheet,
  Shelves,
  TrayCard,
  addAtLeast,
  awaitingPayment,
  countOf,
  dateText,
  feeLabel,
  fitToStock,
  keptQuantities,
  orderAgainLines,
  orderInFlight,
  plural,
  rhythmLine,
  stockCap,
  subtotalOf,
  suppliesFigure,
  supplyMoney,
  trayIsUsual,
  trayLines,
  usualReorder,
  type SupplyFigure,
  type SupplyOrder,
  type SupplyProduct,
  type SupplyVariant,
  type UsualItem,
} from "../flow/supplies";
import { UsualCard } from "../flow/supplies/cards";
import "../flow/supplies/supplies.css";

export default function Supplies() {
  const id = Number(new URLSearchParams(useSearch()).get("supplier"));
  if (Number.isInteger(id) && id > 0) return <Catalogue key={id} id={id} />;
  return <Directory />;
}

/** The one big thin figure, its lead in smaller words above it. */
function SuppliesHead({ figure }: { figure: SupplyFigure }) {
  return (
    <Figure
      className="tf-sup-figure"
      long={figure.value.length > 9}
      caption={figure.caption}
    >
      <span className="tf-sup-figure-lead">{figure.lead}</span>
      {figure.value}
    </Figure>
  );
}

/** Hours booked in the chair over the next fortnight, from the calendar and working hours. */
function useChairHours() {
  const days = useChairDays();
  return days ? days.slice(0, 14).reduce((n, d) => n + d.hours, 0) : null;
}

/** How long the tray's subtotal holds still before delivery rates are asked for again. */
const RATES_SETTLE_MS = 600;

/**
 * The tray's subtotal for the delivery rates query: taken at once when a tray is first restored
 * (or the supplier changes), then only after it has held still for RATES_SETTLE_MS, so a run of
 * quantity changes asks the server once.
 */
function useSettledSubtotal(cents: number, key: string, ready: boolean) {
  const [settled, setSettled] = useState<{ key: string; cents: number } | null>(
    null
  );
  const held = settled && settled.key === key ? settled.cents : null;
  useEffect(() => {
    if (!ready || held === cents) return;
    if (held === null) {
      setSettled({ key, cents });
      return;
    }
    const timer = setTimeout(() => setSettled({ key, cents }), RATES_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [cents, key, ready, held]);
  return held ?? cents;
}

const newest = (orders: SupplyOrder[]) =>
  [...orders].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));

/** A saved tray: variant ids and quantities only. Prices and stock come from the current catalogue. */
function savedBasket(practiceCart: Record<number, number> | null, key: string) {
  let raw: Record<string, unknown> = {};
  try {
    raw = practiceCart ?? JSON.parse(sessionStorage.getItem(key) || "{}");
  } catch {}
  return keptQuantities(raw as Record<number, number>);
}

/**
 * Checkouts closed at the review step on this device, before any payment. The server keeps them as
 * pending orders, so they are left out of the status card here rather than shown as confirming.
 */
const closedKey = (userId?: string | number) =>
  `tattoi-supply-closed-checkouts:${userId}`;
function closedCheckouts(userId?: string | number): number[] {
  try {
    const raw = JSON.parse(sessionStorage.getItem(closedKey(userId)) || "[]");
    return Array.isArray(raw)
      ? raw.filter((n): n is number => Number.isInteger(n))
      : [];
  } catch {
    return [];
  }
}
function rememberClosed(userId: string | number | undefined, orderId: number) {
  const ids = [...new Set([...closedCheckouts(userId), orderId])].slice(-20);
  try {
    sessionStorage.setItem(closedKey(userId), JSON.stringify(ids));
  } catch {
    /* Without storage the closed checkout is still left out on this page. */
  }
  return ids;
}

/* ---------------------------------------------------------------- the directory */
function Directory() {
  const practice = usePractice();
  const { user } = useAuth();
  const query = trpc.suppliers.getSuppliers.useQuery();
  const orders = trpc.supplierOrders.getSupplierOrders.useQuery();
  const rhythm = trpc.supplierOrders.getReorderRecommendations.useQuery(
    undefined,
    { refetchInterval: 60000 }
  );
  const chairHours = useChairHours();
  const [search, setSearch] = useState("");
  const [url, setUrl] = useState("");
  const add = trpc.suppliers.scrapeShopifyStore.useMutation({
    onSuccess: () => {
      setUrl("");
      void query.refetch();
    },
  });
  const items = query.data?.filter(item =>
    item.name.toLowerCase().includes(search.trim().toLowerCase())
  );
  // Supplier-run stores are slow to load, so start loading the first few while the list is open.
  const utils = trpc.useUtils();
  useEffect(() => {
    for (const s of (query.data || []).filter(s => s.merchantId).slice(0, 3))
      void utils.storefront.getArtistStorefront.prefetch({
        slug: `supplier-${s.merchantId}`,
      });
  }, [query.data, utils]);
  // Every saved tray, priced from each supplier's current catalogue.
  const baskets = (query.data || [])
    .map(supplier => ({
      supplier,
      quantities: savedBasket(
        practice ? (practice.cart ?? {}) : null,
        `tattoi-supply-basket:${user?.id}:${supplier.id}`
      ),
    }))
    .filter(b => Object.keys(b.quantities).length > 0);
  const catalogues = trpc.useQueries(t =>
    baskets.map(b =>
      t.suppliers.getSupplierProducts({ supplierId: b.supplier.id })
    )
  );
  const trays = baskets.map((b, i) => {
    const lines = trayLines(
      (catalogues[i]?.data || []).map(toStoreProduct),
      b.quantities
    ).filter(l => l.quantity > 0);
    return {
      supplier: b.supplier,
      currency: b.supplier.currency || "AUD",
      count: countOf(lines),
      subtotal: subtotalOf(lines),
      loading: !catalogues[i]?.data,
    };
  });
  const currencies = [...new Set(trays.map(t => t.currency))];
  const all = (orders.data || []) as SupplyOrder[];
  const sorted = newest(all);
  const lastPaid = sorted.find(o => o.status === "paid") ?? null;
  const [now] = useState(() => Date.now());
  const flight = orderInFlight(sorted, null, now, closedCheckouts(user?.id));
  const figure = suppliesFigure({
    rhythm: rhythm.data?.[0] ?? null,
    trayCount: trays.reduce((n, t) => n + t.count, 0),
    traySubtotal: trays.reduce((n, t) => n + t.subtotal, 0),
    currency: currencies.length > 1 ? null : currencies[0] || "AUD",
    lastOrder: lastPaid,
    chairHours,
    nameSupplier: true,
    now,
  });
  return (
    <FlowScreen name="supplies" tourTitle="Supplies">
      <TopBar title="Supplies" back="/dashboard" align="left" titleAs="h2" />
      <SuppliesHead figure={figure} />
      {flight ? <InFlightCard order={flight} now={now} /> : null}

      {trays.length ? (
        <Card className="tf-sup-suppliers" aria-labelledby="tf-sup-trays">
          <h2 className="tf-h" id="tf-sup-trays">
            {trays.length === 1 ? "Your tray" : "Your trays"}
          </h2>
          {trays.map(t => (
            <Row
              key={t.supplier.id}
              lead={
                <SupplierLogo
                  name={t.supplier.name}
                  logoUrl={t.supplier.logoUrl}
                />
              }
              title={t.supplier.name}
              sub={
                t.loading
                  ? "Checking today’s prices"
                  : t.count
                    ? `${plural(t.count, "item")}, ${supplyMoney(t.subtotal, t.currency)} at today’s prices`
                    : "Nothing still in stock"
              }
              chevron
              href={`/supplies?supplier=${t.supplier.id}&cart=1`}
            />
          ))}
        </Card>
      ) : null}

      <Card className="tf-sup-suppliers" aria-labelledby="tf-sup-list">
        <h2 className="tf-h" id="tf-sup-list">
          Suppliers
        </h2>
        {(query.data?.length ?? 0) > 5 ? (
          <TextField
            label="Search suppliers"
            hideLabel
            type="search"
            placeholder="Search suppliers"
            value={search}
            onChange={setSearch}
          />
        ) : null}
        <LoadState
          loading={query.isLoading}
          error={query.error}
          what="suppliers"
          onRetry={() => void query.refetch()}
        />
        {!query.isLoading && !query.error && !items?.length ? (
          <p className="tf-sub tf-sup-empty">
            {search.trim()
              ? "No suppliers match your search."
              : "No suppliers are listed yet."}
          </p>
        ) : null}
        {items?.map(item => (
          <Row
            key={item.id}
            lead={<SupplierLogo name={item.name} logoUrl={item.logoUrl} />}
            title={item.name}
            sub={
              item.merchantId
                ? "Their own store"
                : `Prices in ${(item.currency || "AUD").toUpperCase()}`
            }
            chevron
            href={
              item.merchantId
                ? `/shop/supplier-${item.merchantId}`
                : `/supplies?supplier=${item.id}`
            }
          />
        ))}
      </Card>

      <LoadState
        loading={orders.isLoading}
        error={orders.error}
        what="your supply orders"
        onRetry={() => void orders.refetch()}
      />
      {/* shown once the orders have loaded, even with none, so the artist can turn on emailing
          suppliers before their first order */}
      {orders.data ? <OrdersCard orders={sorted} now={now} /> : null}
      {sorted.length ? (
        <Link
          href="/supply-orders"
          className="tf-btn tf-btn--quiet tf-btn--block"
        >
          All supply orders
        </Link>
      ) : null}

      {user?.role === "admin" ? (
        <Card>
          <form
            className="tf-sup-form"
            onSubmit={e => {
              e.preventDefault();
              add.mutate({ storeUrl: url });
            }}
          >
            <h2 className="tf-h">Import a supplier catalogue</h2>
            <p className="tf-sub">
              Imported stock limits orders only where the store shares exact
              counts. Otherwise it shows only whether each option is available.
            </p>
            <TextField
              label="Store URL"
              type="url"
              required
              value={url}
              onChange={setUrl}
              disabled={add.isPending}
              tone={add.error ? "bad" : undefined}
              hint={add.error?.message}
            />
            <Button type="submit" disabled={add.isPending || !url.trim()}>
              {add.isPending ? "Importing" : "Import catalogue"}
            </Button>
          </form>
        </Card>
      ) : null}
    </FlowScreen>
  );
}

function SupplierLogo({
  name,
  logoUrl,
}: {
  name: string;
  logoUrl?: string | null;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="tf-sup-logo" aria-hidden="true">
      {logoUrl && !failed ? (
        <img
          src={getAssetUrl(logoUrl)}
          alt=""
          onError={() => setFailed(true)}
        />
      ) : (
        name.trim().charAt(0).toUpperCase() || <Icon name="box" size={18} />
      )}
    </span>
  );
}

type ApiProduct = {
  id: number;
  title: string;
  category: string | null;
  imageUrl: string | null;
  variants: {
    id: number;
    title: string;
    priceCents: number;
    inventoryCount: number;
    /** 1 when the import gave an exact count; 0 when the count only says available or not. */
    stockExact?: number | null;
  }[];
};
/**
 * The catalogue as the store shows it: every option with its current price and stock. The server always
 * sends stockExact; sample data without it is read as exact, so its counts still hold.
 */
const toStoreProduct = (p: ApiProduct): SupplyProduct => ({
  id: p.id,
  title: p.title.trim(),
  category: p.category,
  imageUrl: p.imageUrl,
  variants: p.variants.map(v => ({
    id: v.id,
    name: v.title,
    priceCents: v.priceCents,
    stock: v.inventoryCount,
    exact: v.stockExact == null ? true : v.stockExact === 1,
  })),
});

/* ---------------------------------------------------------------- one supplier */
function Catalogue({ id }: { id: number }) {
  const practice = usePractice();
  const supplier = trpc.suppliers.getSupplier.useQuery({ id });
  const query = trpc.suppliers.getSupplierProducts.useQuery({ supplierId: id });
  const { user } = useAuth();
  const basketKey = `tattoi-supply-basket:${user?.id}:${id}`;
  // Variant ids and quantities only; 0 is a line taken out of this order, kept in view until the page is left.
  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [restoredKey, setRestoredKey] = useState("");
  const [stockAdjusted, setStockAdjusted] = useState(false);
  const [selected, setSelected] = useState<{
    product: SupplyProduct;
    variantId: number | null;
  } | null>(null);
  const [shipping, setShipping] = useState<string | null>(null);
  const [reorderNote, setReorderNote] = useState("");
  const [traySource, setTraySource] = useState<string | null>(null);
  const trayRef = useRef<HTMLDivElement>(null);
  const slide = useRef<SlideBarHandle>(null);
  const [now] = useState(() => Date.now());
  const search = new URLSearchParams(useSearch());
  const reorderId = Number(search.get("reorder"));
  const nav = useNav();
  const [closed, setClosed] = useState(() => closedCheckouts(user?.id));
  useEffect(() => setClosed(closedCheckouts(user?.id)), [user?.id]);
  /*
   * The directory and each supplier share the path /supplies, and so one remembered scroll: this page
   * opens at the top and leaves the directory's place as it found it.
   */
  useLayoutEffect(() => {
    const directoryTop = nav?.savedScroll("/supplies");
    return () => nav?.saveScroll("/supplies", directoryTop ?? 0);
  }, [nav]);

  useEffect(() => {
    if (!user) return;
    setQuantities(
      savedBasket(practice ? (practice.cart ?? {}) : null, basketKey)
    );
    setRestoredKey(basketKey);
  }, [basketKey, user?.id]);
  useEffect(() => {
    if (restoredKey !== basketKey) return;
    const kept = keptQuantities(quantities);
    if (practice) {
      if (JSON.stringify(kept) !== JSON.stringify(practice.cart ?? {}))
        practice.saveCart?.(kept);
      return;
    }
    try {
      sessionStorage.setItem(basketKey, JSON.stringify(kept));
    } catch {
      /* The tray stays usable when storage is unavailable. */
    }
  }, [basketKey, restoredKey, quantities]);

  const products: SupplyProduct[] = (query.data || []).map(toStoreProduct);
  // A saved tray is checked against today's catalogue once both are in.
  useEffect(() => {
    if (!query.data || restoredKey !== basketKey) return;
    const { next, changed } = fitToStock(products, quantities);
    if (changed) {
      setStockAdjusted(true);
      setQuantities(next);
    }
  }, [query.data, quantities, restoredKey, basketKey]);

  const orders = trpc.supplierOrders.getSupplierOrders.useQuery(undefined, {
    // only while a checkout started in the last hour may still be confirming
    refetchInterval: q =>
      (q.state.data as SupplyOrder[] | undefined)?.some(
        o => o.supplierId === id && !closed.includes(o.id) && awaitingPayment(o)
      )
        ? 15000
        : false,
  });
  const rhythm = trpc.supplierOrders.getReorderRecommendations.useQuery();
  const traySubtotal =
    restoredKey === basketKey
      ? subtotalOf(trayLines(products, quantities).filter(l => l.quantity > 0))
      : 0;
  // The subtotal picks the rates checkout will accept. The tray filters the rates itself as
  // quantities move, so the server is asked again only once the tray settles, not on every change;
  // the last answer stays up while a new one loads, and checkout re-checks the rate it is sent.
  const ratesSubtotal = useSettledSubtotal(
    traySubtotal,
    basketKey,
    restoredKey === basketKey
  );
  const rates = trpc.supplierOrders.getShippingRates.useQuery(
    { supplierId: id, subtotalCents: ratesSubtotal },
    { placeholderData: keepPreviousData }
  );
  const chairHours = useChairHours();
  const create = trpc.supplierOrders.createSupplierCheckout.useMutation();
  const [created, setCreated] = useState<Created | null>(null);
  const [checkout, setCheckout] = useState(false);
  // lane b10-supplies-usual: the usual order saved on the artist's account, and which slide opened checkout
  const usualQuery = trpc.supplierOrders.getUsualOrder.useQuery({
    supplierId: id,
  });
  const saveUsual = trpc.supplierOrders.setUsualOrder.useMutation();
  const usualSlide = useRef<SlideBarHandle>(null);
  const [checkoutFrom, setCheckoutFrom] = useState<"tray" | "usual">("tray");

  const mine = newest(
    ((orders.data || []) as SupplyOrder[]).filter(o => o.supplierId === id)
  );
  // Order again is limited only by exact counts: an option that is just available takes the whole quantity.
  const last = orders.data
    ? fromLastOrder(
        orders.data as SupplyOrder[],
        id,
        products.map(p => ({
          ...p,
          variants: p.variants.map(v => ({ ...v, stock: stockCap(v) })),
        }))
      )
    : null;
  const usual = rhythm.data?.find(r => r.supplierId === id) ?? null;
  const usualItems = (usualQuery.data?.items ?? []) as UsualItem[];
  const usualCover = usualQuery.data?.coverHours ?? null;
  const flight = orderInFlight(mine, id, now, closed);

  const lines =
    restoredKey === basketKey ? trayLines(products, quantities) : [];
  const inOrder = lines.filter(l => l.quantity > 0);
  const currency = supplier.data?.currency || "AUD";
  const name = supplier.data?.name || "Supplier";

  const toTray = () =>
    requestAnimationFrame(() =>
      trayRef.current?.scrollIntoView({
        behavior: prefersReducedMotion() ? "auto" : "smooth",
        block: "start",
      })
    );
  /** Change the tray, with an Undo that puts back only what this change touched. */
  const change = (
    next: (current: Record<number, number>) => Record<number, number>,
    text: string,
    source?: string | null
  ) => {
    const before = quantities;
    const after = next(before);
    const touched = Object.keys({ ...before, ...after })
      .map(Number)
      .filter(v => before[v] !== after[v]);
    if (!touched.length) return false;
    const sourceBefore = traySource;
    setQuantities(after);
    if (source !== undefined) setTraySource(source);
    undoPill(
      text,
      () => {
        setQuantities(current => {
          const back = { ...current };
          for (const v of touched)
            if (v in before) back[v] = before[v];
            else delete back[v];
          return back;
        });
        if (source !== undefined) setTraySource(sourceBefore);
      },
      { undone: "Your tray is back as it was" }
    );
    return true;
  };
  const orderAgain = (order: SupplyOrder) => {
    const added = change(
      current => addAtLeast(current, orderAgainLines(order, products)),
      `Added from your ${dateText(order.createdAt)} order`,
      `From your ${dateText(order.createdAt)} order, at today’s prices`
    );
    if (added) toTray();
    else toast("Everything from that order is already in your tray");
  };

  /** Saves the usual order (the whole set), then reads it and the reorder date back. */
  const storeUsual = async (
    items: { variantId: number; quantity: number }[],
    coverHours: number | null | undefined,
    done: string
  ) => {
    try {
      await saveUsual.mutateAsync({
        supplierId: id,
        items,
        ...(coverHours === undefined ? {} : { coverHours }),
      });
      void usualQuery.refetch();
      void rhythm.refetch();
      toast(done, { icon: "check" });
      return true;
    } catch (error) {
      toast(
        error instanceof Error && error.message
          ? error.message
          : "Your usual order couldn’t be saved. Try again.",
        { tone: "attention" }
      );
      return false;
    }
  };
  /** Opens checkout for the tray or the usual order: stock and prices are checked by the server. */
  const openCheckout = async (
    from: "tray" | "usual",
    items: { productId: number; variantId: number; quantity: number }[],
    shippingRateName?: string
  ) => {
    try {
      const data = await create.mutateAsync({
        supplierId: id,
        items,
        shippingRateName,
      });
      setCheckoutFrom(from);
      setCreated(data);
      return { ok: true } as const;
    } catch (error) {
      // Stock or delivery moved since the tray loaded: show today's, and say what changed.
      const code = (error as { data?: { code?: string } } | null)?.data?.code;
      if (code === "CONFLICT") {
        setShipping(null);
        void rates.refetch();
        void query.refetch();
        if (from === "usual") void usualQuery.refetch();
      }
      return {
        ok: false,
        error:
          error instanceof Error && error.message
            ? error.message
            : "Checkout couldn’t open. Try again.",
      } as const;
    }
  };

  // A link from an order (?reorder=12) fills the tray from it once, where stock allows.
  const reordered = useRef(false);
  useEffect(() => {
    if (
      !reorderId ||
      reordered.current ||
      !query.data ||
      !orders.data ||
      restoredKey !== basketKey
    )
      return;
    const order = (orders.data as SupplyOrder[]).find(
      o => o.id === reorderId && o.supplierId === id && o.status === "paid"
    );
    if (!order) return;
    reordered.current = true;
    setQuantities(current =>
      addAtLeast(current, orderAgainLines(order, products))
    );
    setTraySource(
      `From your ${dateText(order.createdAt)} order, at today’s prices`
    );
    setReorderNote(
      "Items from that order are in your tray where still in stock, limited to what the supplier has. Check today’s prices before you check out."
    );
  }, [orders.data, query.data, restoredKey, basketKey, reorderId, id]);

  // A supplier that runs its own store sells from there; its catalogue here is empty.
  if (supplier.data?.merchantId)
    return (
      <Redirect to={`/shop/supplier-${supplier.data.merchantId}`} replace />
    );

  const figure = suppliesFigure({
    rhythm: usual,
    trayCount: countOf(inOrder),
    traySubtotal: subtotalOf(inOrder),
    currency,
    lastOrder: mine.find(o => o.status === "paid") ?? null,
    chairHours,
    now,
  });
  // the order just placed is already the status card; its row in Orders still offers it again
  const againShown =
    last &&
    flight?.id !== last.order.id &&
    !last.lines.every(l => (quantities[l.variant.id] || 0) >= l.quantity);
  const inTrayOf = (p: SupplyProduct) =>
    p.variants.reduce((n, v) => n + (quantities[v.id] || 0), 0);
  const photo = (item: SupplyOrder["items"][number]) =>
    (
      products.find(p => p.id === item.supplierProductId) ??
      products.find(p => p.title === item.productTitle.trim())
    )?.imageUrl;
  const gone = !supplier.isLoading && !supplier.error && !supplier.data;

  return (
    <FlowScreen name="supplies" tourTitle="Supplies" restoreScroll={false}>
      {/* Back reaches the directory even from a link with nothing behind it */}
      <TopBar title={name} back="/supplies" align="left" titleAs="h2" />
      {gone ? (
        <Card className="tf-sup-again">
          <h1 className="tf-h">This supplier is no longer available</h1>
          <p className="tf-sub">
            Their catalogue has been taken down. Past orders stay in your supply
            orders.
          </p>
          <Button href="/supplies">All suppliers</Button>
        </Card>
      ) : (
        <SuppliesHead figure={figure} />
      )}
      <LoadState
        loading={supplier.isLoading || query.isLoading}
        error={supplier.error || query.error}
        what={supplier.data ? `${name}’s shelves` : "this supplier"}
        onRetry={() => {
          void supplier.refetch();
          void query.refetch();
        }}
      />
      {flight ? <InFlightCard order={flight} now={now} /> : null}
      {stockAdjusted ? (
        <p className="tf-sup-status" role="status">
          Some saved items are no longer in stock, or {name} has fewer than you
          had, so your tray has been brought down to match.
        </p>
      ) : null}
      {reorderNote ? (
        <p className="tf-sup-status" role="status">
          {reorderNote}
        </p>
      ) : null}

      {lines.length && supplier.data ? (
        <div ref={trayRef}>
          <TrayCard
            ref={slide}
            supplierName={name}
            currency={currency}
            caption={traySource ?? `At today’s prices from ${name}`}
            lines={lines}
            rates={rates.data?.rates ?? null}
            hasZones={rates.data?.hasZones ?? null}
            shipsToCountry={rates.data?.shipsToCountry ?? null}
            artistCountry={rates.data?.artistCountry ?? null}
            ratesLoading={rates.isLoading}
            ratesError={!!rates.error}
            onRetryRates={() => void rates.refetch()}
            artistCurrency={rates.data?.artistCurrency ?? null}
            shipping={shipping}
            onShipping={setShipping}
            onQuantity={(variantId, quantity) =>
              setQuantities(current => ({ ...current, [variantId]: quantity }))
            }
            onOpen={(productId, variantId) => {
              const product = products.find(p => p.id === productId);
              if (product) setSelected({ product, variantId });
            }}
            onCheckout={shippingRateName =>
              openCheckout(
                "tray",
                inOrder.map(({ productId, variantId, quantity }) => ({
                  productId,
                  variantId,
                  quantity,
                })),
                shippingRateName
              )
            }
            afterCheckout={() => setCheckout(true)}
            onMakeUsual={() =>
              storeUsual(
                inOrder.map(({ variantId, quantity }) => ({
                  variantId,
                  quantity,
                })),
                undefined,
                `Saved as your usual order from ${name}`
              )
            }
            isUsual={trayIsUsual(usualItems, inOrder)}
            savingUsual={saveUsual.isPending}
          />
        </div>
      ) : null}

      {usualItems.length && supplier.data ? (
        <UsualCard
          ref={usualSlide}
          supplierName={name}
          currency={currency}
          items={usualItems}
          coverHours={usualCover}
          rhythm={usual}
          now={now}
          saving={saveUsual.isPending}
          onCoverHours={hours =>
            storeUsual(
              usualItems.map(({ variantId, quantity }) => ({
                variantId,
                quantity,
              })),
              hours,
              hours
                ? `Your usual order lasts about ${plural(hours, "chair hour")}`
                : "The reorder date goes by your calendar and paid orders again"
            )
          }
          onReorder={() =>
            openCheckout(
              "usual",
              usualReorder(usualItems).lines.map(
                ({ productId, variantId, quantity }) => ({
                  productId,
                  variantId,
                  quantity,
                })
              )
            )
          }
          afterReorder={() => setCheckout(true)}
        />
      ) : null}

      {againShown && last ? (
        <OrderAgainCard
          order={last.order as SupplyOrder}
          lines={last.lines}
          currency={currency}
          onAdd={() => orderAgain(last.order as SupplyOrder)}
        />
      ) : null}

      {query.data && supplier.data ? (
        <Shelves
          products={products}
          currency={currency}
          supplierName={name}
          inTray={inTrayOf}
          onOpen={product => setSelected({ product, variantId: null })}
          rhythmText={rhythmLine(usual, now)}
        />
      ) : null}

      {mine.length ? (
        <OrdersCard
          orders={mine}
          title="Orders"
          showSupplier={false}
          photo={photo}
          onOrderAgain={orderAgain}
          now={now}
        />
      ) : null}
      <Link
        href="/supply-orders"
        className="tf-btn tf-btn--quiet tf-btn--block"
      >
        All supply orders
      </Link>

      <ProductSheet
        product={selected?.product ?? null}
        variantId={selected?.variantId}
        supplierName={name}
        passesOrders={!!supplier.data?.merchantId}
        currency={currency}
        inTray={variantId => quantities[variantId] || 0}
        onSet={(variant: SupplyVariant, quantity: number) => {
          const title = selected?.product.title ?? "Item";
          const had = quantities[variant.id] || 0;
          change(
            current => {
              const next = { ...current };
              if (quantity > 0) next[variant.id] = quantity;
              else delete next[variant.id];
              return next;
            },
            quantity === 0
              ? `${title} taken out of your tray`
              : had
                ? `${title} changed to ${quantity} in your tray`
                : `${title} added to your tray`
          );
        }}
        onClose={() => setSelected(null)}
      />

      {checkout && created && supplier.data ? (
        <SupplyCheckout
          data={created}
          supplierName={name}
          onClose={step => {
            if (step === "review")
              setClosed(rememberClosed(user?.id, created.orderId));
            setCheckout(false);
            setCreated(null);
            slide.current?.reset();
            usualSlide.current?.reset();
          }}
          onConfirmed={() => {
            // a reorder of the usual leaves the tray as it was
            if (checkoutFrom === "usual") return;
            setQuantities({});
            setTraySource(null);
          }}
          onPaid={() => {
            setCheckout(false);
            setCreated(null);
            if (checkoutFrom === "tray") setQuantities({});
            slide.current?.reset();
            usualSlide.current?.reset();
            void rhythm.refetch();
          }}
        />
      ) : null}
    </FlowScreen>
  );
}

type Created = {
  clientSecret: string;
  orderId: number;
  subtotalCents: number;
  platformFeeCents: number;
  shippingCents: number;
  /** The supplier's rate checkout charged, or null when they charge nothing for delivery. */
  shippingRateName?: string | null;
  totalCents: number;
  currency: string;
  exchangeRate: number;
  supplierCurrency: string;
};

/**
 * The secure checkout the tray's slide opens, with the totals the server worked out: review, pay in the
 * Stripe payment form, then wait for the webhook to confirm. Nothing here pays on its own.
 */
function SupplyCheckout({
  data,
  supplierName,
  onClose,
  onPaid,
  onConfirmed,
}: {
  data: Created;
  supplierName: string;
  /** Says which step it was closed from: from review nothing can have been paid. */
  onClose: (step: "review" | "payment" | "confirming") => void;
  onPaid: () => void;
  onConfirmed: () => void;
}) {
  const [step, setStep] = useState<"review" | "payment" | "confirming">(
    "review"
  );
  const [timedOut, setTimedOut] = useState(false);
  const confirmation = trpc.supplierOrders.getSupplierOrderStatus.useQuery(
    { orderId: data.orderId },
    {
      enabled: step === "confirming",
      refetchInterval: step === "confirming" && !timedOut ? 2000 : false,
    }
  );
  const utils = trpc.useUtils();
  const cleared = useRef(false);
  useEffect(() => {
    if (step !== "confirming") return;
    const timeout = setTimeout(() => setTimedOut(true), 60000);
    return () => clearTimeout(timeout);
  }, [step]);
  useEffect(() => {
    if (confirmation.data?.success && !cleared.current) {
      cleared.current = true;
      onConfirmed();
      void utils.supplierOrders.getSupplierOrders.invalidate();
      void utils.suppliers.invalidate();
    }
  }, [confirmation.data?.success, utils, onConfirmed]);
  return (
    <SheetShell
      isOpen
      title={
        confirmation.data?.success
          ? "Payment confirmed"
          : step === "confirming"
            ? "Confirming your order"
            : `Order from ${supplierName}`
      }
      onClose={() => (confirmation.data?.success ? onPaid() : onClose(step))}
    >
      <div className="v3-stack">
        {confirmation.data?.success ? (
          <Panel>
            <Status tone="success">Paid</Status>
            <h2>Order #{data.orderId}</h2>
            <p>
              Your payment is confirmed and recorded. Shipping confirmation
              comes from {supplierName}.
            </p>
            <Link
              className="v3-action v3-action-secondary"
              href={`/supply-orders?order=${data.orderId}`}
              onClick={onPaid}
            >
              View order status
            </Link>
            <Action onClick={onPaid}>Done</Action>
          </Panel>
        ) : step === "confirming" ? (
          <Panel>
            <p role="status">
              Payment was submitted. Please don’t pay again. You can check this
              order in Supply orders.
            </p>
            {confirmation.error ? (
              <p role="alert">{confirmation.error.message}</p>
            ) : null}
            <Action tone="secondary" onClick={() => confirmation.refetch()}>
              Check confirmation
            </Action>
            <Link
              className="v3-action v3-action-secondary"
              href={`/supply-orders?order=${data.orderId}`}
            >
              Your supply orders
            </Link>
          </Panel>
        ) : step === "payment" ? (
          <DotsCheckout
            clientSecret={data.clientSecret}
            amountCents={data.totalCents}
            onBack={() => setStep("review")}
            onComplete={() => {
              setStep("confirming");
              setTimedOut(false);
            }}
          />
        ) : (
          <>
            <Panel>
              <dl className="v3-facts">
                <div>
                  <dt>Products</dt>
                  <dd>{supplyMoney(data.subtotalCents, data.currency)}</dd>
                </div>
                <div>
                  <dt>
                    {data.shippingRateName
                      ? `Shipping, ${data.shippingRateName}`
                      : "Shipping"}
                  </dt>
                  <dd>
                    {data.shippingCents
                      ? supplyMoney(data.shippingCents, data.currency)
                      : "Free delivery"}
                  </dd>
                </div>
                <div>
                  <dt>{feeLabel(data.currency)}</dt>
                  <dd>{supplyMoney(data.platformFeeCents, data.currency)}</dd>
                </div>
                <div>
                  <dt>Total due</dt>
                  <dd>
                    <strong>
                      {supplyMoney(data.totalCents, data.currency)}
                    </strong>
                  </dd>
                </div>
              </dl>
            </Panel>
            {data.supplierCurrency.toUpperCase() !==
              data.currency.toUpperCase() && (
              <p className="v3-muted">
                Converted from {data.supplierCurrency.toUpperCase()} at the
                checkout rate of {data.exchangeRate}.
              </p>
            )}
            <p className="v3-muted">
              Stock and prices were checked just now. You pay on the next step.
            </p>
            <Action onClick={() => setStep("payment")}>
              Continue to secure checkout
            </Action>
            <Action tone="secondary" onClick={() => onClose("review")}>
              Edit order
            </Action>
          </>
        )}
      </div>
    </SheetShell>
  );
}
