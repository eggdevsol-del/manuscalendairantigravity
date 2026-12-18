import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Router, Switch } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const DAY = 86400000;
const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  checkout: null as null | ((input: any) => Promise<unknown>),
  suppliers: [] as any[],
  products: [] as any[],
  orders: [] as any[],
  rhythm: [] as any[],
  rates: [] as any[],
  /** getShippingRates' zone flags; undefined fields are left out, as older answers did. */
  zones: {} as { hasZones?: boolean; shipsToCountry?: boolean },
  rateInputs: [] as any[],
  ratesRefetch: vi.fn(),
  productsRefetch: vi.fn(),
  /** supplierOrders.getUsualOrder's answer: the artist's usual order with the supplier. */
  usual: null as null | { items: any[]; coverHours: number | null },
  /** getSupplierOrderStatus's answer: success once the webhook has recorded the payment. */
  status: { success: false, status: "pending" } as {
    success: boolean;
    status: string;
  },
}));
const query = vi.hoisted(() => (data: () => unknown) => ({
  useQuery: () => ({
    data: data(),
    isLoading: false,
    isSuccess: true,
    error: null,
    refetch: () => {},
  }),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "mara", role: "artist" } }),
}));
vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => null,
}));
vi.mock("@/components/tooltip-tour/TourHelp", () => ({ TourHelp: () => null }));
vi.mock("../components/SupplyStore", () => ({ useChairDays: () => null }));
vi.mock("@/components/ui/overlays/sheet-shell", () => ({
  SheetShell: ({ isOpen, title, children }: any) =>
    isOpen ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
}));
vi.mock("@/components/ui/ssot/DotsCheckout", () => ({
  DotsCheckout: ({
    amountCents,
    onComplete,
  }: {
    amountCents: number;
    onComplete: () => void;
  }) => (
    <>
      <p>Stripe payment form for {amountCents}</p>
      <button type="button" onClick={onComplete}>
        Pay in the Stripe form
      </button>
    </>
  ),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      storefront: { getArtistStorefront: { prefetch: vi.fn() } },
      supplierOrders: {
        getSupplierOrders: { invalidate: vi.fn() },
        getSupplierOrderStatus: { invalidate: vi.fn() },
      },
      suppliers: { invalidate: vi.fn() },
      artistSettings: { get: { invalidate: vi.fn() } },
    }),
    // OrdersCard's switch for emailing paid orders to suppliers (off, as the server defaults it)
    artistSettings: {
      get: query(() => ({ emailSupplierOrders: 0 })),
      upsert: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
    useQueries: (pick: (t: any) => unknown[]) =>
      pick({
        suppliers: {
          getSupplierProducts: (input: { supplierId: number }) => input,
        },
      }).map(() => ({ data: m.products })),
    suppliers: {
      getSuppliers: query(() => m.suppliers),
      getSupplier: {
        useQuery: (input: { id: number }) => ({
          data: m.suppliers.find(s => s.id === input.id),
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        }),
      },
      getSupplierProducts: {
        useQuery: () => ({
          data: m.products,
          isLoading: false,
          isSuccess: true,
          error: null,
          refetch: m.productsRefetch,
        }),
      },
      scrapeShopifyStore: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
      },
    },
    supplierOrders: {
      getSupplierOrders: query(() => m.orders),
      getReorderRecommendations: query(() => m.rhythm),
      getShippingRates: {
        useQuery: (input: any) => {
          m.rateInputs.push(input);
          return {
            data: {
              rates: m.rates,
              ...m.zones,
              artistCountry: "AU",
              artistCurrency: "AUD",
            },
            isLoading: false,
            error: null,
            refetch: m.ratesRefetch,
          };
        },
      },
      getSupplierOrderStatus: query(() => m.status),
      sendOrderToSupplier: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      markSupplierOrderDelivered: {
        useMutation: () => ({ mutateAsync: vi.fn() }),
      },
      createSupplierCheckout: {
        useMutation: () => ({
          mutateAsync: (input: any) => {
            m.calls.push({ path: "createSupplierCheckout", input });
            return m.checkout!(input);
          },
        }),
      },
      getUsualOrder: {
        useQuery: (input: { supplierId: number }) => ({
          data:
            input.supplierId === 1
              ? (m.usual ?? { items: [], coverHours: null })
              : { items: [], coverHours: null },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        }),
      },
      setUsualOrder: {
        useMutation: () => ({
          mutateAsync: (input: any) => {
            m.calls.push({ path: "setUsualOrder", input });
            return Promise.resolve({ saved: input.items.length });
          },
          isPending: false,
        }),
      },
    },
  },
}));

import { seedPractice } from "@shared/practice";
import { queryPracticeControl } from "@shared/practiceControls";
import { PRACTICE_TOURS } from "@shared/practiceTours";
import { FlowHost } from "../flow/FlowHost";
import { ToastHost, resetToasts } from "../flow/Toast";
import Supplies from "./Supplies";
import { SupplyOrders } from "./Purchases";

const now = Date.now();
const supplier = {
  id: 1,
  name: "Northside Supply",
  currency: "AUD",
  logoUrl: null,
  merchantId: null,
  isActive: 1,
};
const own = { ...supplier, id: 3, name: "Studio Box Co", merchantId: 7 };
const products = [
  {
    id: 1,
    title: "Dynamic Black",
    category: "Ink",
    imageUrl: null,
    variants: [
      { id: 11, title: "240 ml", priceCents: 3800, inventoryCount: 3 },
    ],
  },
  {
    id: 4,
    title: "Round Liner 3RL",
    category: "Needles",
    imageUrl: null,
    variants: [
      { id: 41, title: "Box of 20", priceCents: 4200, inventoryCount: 30 },
    ],
  },
];
const order = (id: number, daysAgo: number, over: any = {}) => ({
  id,
  supplierId: 1,
  status: "paid",
  createdAt: new Date(now - daysAgo * DAY).toISOString(),
  subtotalCents: 12200,
  shippingCents: 1500,
  platformFeeCents: 500,
  totalCents: 14200,
  currency: "AUD",
  shopifyDraftOrderId: "gid://1",
  shopifyDraftOrderName: "#D1042",
  supplier,
  items: [
    {
      id: 1,
      supplierProductId: 1,
      variantId: 11,
      productTitle: "Dynamic Black",
      variantTitle: "240 ml",
      quantity: 5,
      priceCents: 3800,
    },
    {
      id: 2,
      supplierProductId: 4,
      variantId: 41,
      productTitle: "Round Liner 3RL",
      variantTitle: "Box of 20",
      quantity: 2,
      priceCents: 4200,
    },
  ],
  ...over,
});
const created = {
  clientSecret: "cs_test",
  orderId: 16,
  subtotalCents: 7600,
  platformFeeCents: 500,
  shippingCents: 1500,
  totalCents: 9600,
  currency: "AUD",
  exchangeRate: 1,
  supplierCurrency: "AUD",
};

function show(path: string, { host = false } = {}) {
  const loc = memoryLocation({ path, record: true });
  const routes = (
    <Switch>
      <Route path="/supplies" component={Supplies} />
      <Route path="/supply-orders" component={SupplyOrders} />
      <Route path="/shop/:slug">
        {(p: { slug: string }) => <p>Store {p.slug}</p>}
      </Route>
    </Switch>
  );
  render(
    <Router hook={loc.hook} searchHook={loc.searchHook}>
      <ToastHost />
      {host ? <FlowHost>{routes}</FlowHost> : routes}
    </Router>
  );
  return loc;
}
const thumb = () => screen.getByRole("button", { name: /Press Enter/ });

beforeEach(() => {
  m.calls = [];
  m.suppliers = [supplier, own];
  m.products = products;
  m.orders = [];
  m.rhythm = [];
  m.rates = [
    {
      name: "Standard",
      priceCents: 1500,
      currency: "AUD",
      minOrderSubtotalCents: null,
      maxOrderSubtotalCents: 24999,
    },
    {
      name: "Free delivery",
      priceCents: 0,
      currency: "AUD",
      minOrderSubtotalCents: 25000,
      maxOrderSubtotalCents: null,
    },
  ];
  m.checkout = async () => created;
  m.usual = null;
  m.status = { success: false, status: "pending" };
  m.zones = {};
  m.rateInputs = [];
  m.ratesRefetch.mockReset();
  m.productsRefetch.mockReset();
  sessionStorage.clear();
});
afterEach(() => {
  act(() => resetToasts());
  vi.useRealTimers();
});

describe("a supplier's catalogue", () => {
  it("costs the saved tray and opens the real checkout from the slide, once", async () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 2 })
    );
    show("/supplies?supplier=1");
    const tray = screen
      .getByRole("heading", { name: "Your tray" })
      .closest("section, div.tf-card, [class*=tf-sup-tray]") as HTMLElement;
    expect(within(tray).getByText("A$174 more for free delivery")).toBeTruthy();
    expect(within(tray).getByText("Platform fee, 3.4% (min A$5)")).toBeTruthy();
    // A$76 + A$15 shipping + A$5 minimum fee
    expect(
      within(tray).getByRole("button", {
        name: /Slide to check out, A\$96\.00/,
      })
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();

    vi.useFakeTimers();
    await act(async () => {
      fireEvent.keyDown(thumb(), { key: "Enter" });
      fireEvent.keyDown(thumb(), { key: "Enter" });
    });
    expect(m.calls).toEqual([
      {
        path: "createSupplierCheckout",
        input: {
          supplierId: 1,
          items: [{ productId: 1, variantId: 11, quantity: 2 }],
          shippingRateName: "Standard",
        },
      },
    ]);
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    const sheet = screen.getByRole("dialog", {
      name: "Order from Northside Supply",
    });
    // the server's totals, and nothing paid until the Stripe step
    expect(within(sheet).getByText("A$76.00")).toBeTruthy();
    expect(within(sheet).getByText("A$96.00")).toBeTruthy();
    expect(screen.queryByText(/Stripe payment form/)).toBeNull();
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Continue to secure checkout" })
    );
    expect(screen.getByText("Stripe payment form for 9600")).toBeTruthy();
  });

  it("puts the slide back with the server's words when checkout is refused", async () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 2 })
    );
    m.checkout = async () => {
      throw new Error(
        '"Dynamic Black" is out of stock or insufficient quantity.'
      );
    };
    show("/supplies?supplier=1");
    await act(async () => {
      fireEvent.keyDown(thumb(), { key: "Enter" });
    });
    expect(
      (await screen.findAllByText(/out of stock or insufficient quantity/))
        .length
    ).toBeGreaterThan(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(thumb()).toBeTruthy();
  });

  it("will not open checkout when no shipping rate takes the order", () => {
    m.rates = [
      {
        name: "Bulk",
        priceCents: 0,
        currency: "AUD",
        minOrderSubtotalCents: 50000,
        maxOrderSubtotalCents: null,
      },
    ];
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 1 })
    );
    show("/supplies?supplier=1");
    expect(
      screen.getByText(/None of Northside Supply’s shipping rates covers/)
    ).toBeTruthy();
    expect(
      thumb().getAttribute("aria-disabled") === "true" ||
        (thumb() as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("orders again from the last paid order into this visit's tray, within stock", () => {
    m.orders = [order(12, 20)];
    show("/supplies?supplier=1");
    expect(screen.getByText("Last ordered")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Your tray" })).toBeNull();
    // 5 Dynamic Black were ordered but only 3 are in stock
    fireEvent.click(
      screen.getByRole("button", { name: "Add 5 to your tray, A$198.00" })
    );
    expect(screen.getByRole("heading", { name: "Your tray" })).toBeTruthy();
    expect(
      JSON.parse(sessionStorage.getItem("tattoi-supply-basket:mara:1")!)
    ).toEqual({ 11: 3, 41: 2 });
    expect(screen.getByText(/Added from your/)).toBeTruthy();
  });

  it("counts down to a reorder only from the server's rhythm", () => {
    m.orders = [order(12, 20), order(9, 49)];
    m.rhythm = [
      {
        supplierId: 1,
        supplierName: "Northside Supply",
        orderId: 12,
        intervalDays: 29,
        dueAt: new Date(now + 9 * DAY).toISOString(),
        due: false,
        sampleOrders: 2,
        items: [],
      },
    ];
    show("/supplies?supplier=1");
    expect(screen.getByText("Reorder due in")).toBeTruthy();
    expect(
      screen.getByText(
        /You restock about every 29 days, going by 2 paid orders/
      )
    ).toBeTruthy();
  });

  it("says nothing was paid after checkout is closed at the review", async () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 2 })
    );
    // the server inserts a pending order for every checkout it opens
    m.checkout = async () => {
      m.orders = [
        order(16, 0, {
          status: "pending",
          createdAt: new Date().toISOString(),
          shopifyDraftOrderId: null,
          shopifyDraftOrderName: null,
          items: [order(16, 0).items[0]],
        }),
      ];
      return created;
    };
    show("/supplies?supplier=1");
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.keyDown(thumb(), { key: "Enter" });
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    fireEvent.click(screen.getByRole("button", { name: "Edit order" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".tf-sup-flight")).toBeNull();
    expect(document.body.textContent).not.toMatch(
      /Confirming|don.t pay again/i
    );
    // the order list says what the server holds, honestly
    expect(screen.getByText("Checkout not finished")).toBeTruthy();
    expect(thumb()).toBeTruthy();
  });

  it("goes back to the directory from a supplier opened by a link", () => {
    const loc = show("/supplies?supplier=1", { host: true });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { name: "Suppliers" })).toBeTruthy();
    expect(loc.history?.at(-1)).toBe("/supplies");
  });

  it("shows an order just paid once, as its status, not again as Order again", () => {
    m.orders = [order(12, 0)];
    show("/supplies?supplier=1");
    expect(screen.getByRole("heading", { name: "Paid" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Order again" })).toBeNull();
    expect(screen.queryByText(/passing it to/)).toBeNull();
  });

  it("sends a supplier that runs its own store to that store", () => {
    show("/supplies?supplier=3");
    expect(screen.getByText("Store supplier-7")).toBeTruthy();
  });
});

describe("supplier checkout truth", () => {
  const trayOf = () =>
    screen
      .getByRole("heading", { name: "Your tray" })
      .closest("[class*=tf-sup-tray]") as HTMLElement;
  const disabled = () =>
    thumb().getAttribute("aria-disabled") === "true" ||
    (thumb() as HTMLButtonElement).disabled;

  it("asks for rates with the tray's subtotal", () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 2 })
    );
    show("/supplies?supplier=1");
    expect(m.rateInputs.at(-1)).toEqual({ supplierId: 1, subtotalCents: 7600 });
  });

  it("asks for rates again once the tray holds still, not on every change", async () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 41: 1 })
    );
    vi.useFakeTimers();
    show("/supplies?supplier=1");
    expect(m.rateInputs.at(-1)).toEqual({ supplierId: 1, subtotalCents: 4200 });
    const bar = within(trayOf()).getByRole("slider", {
      name: /Round Liner 3RL.*quantity/,
    });
    for (let step = 0; step < 3; step++)
      await act(async () => {
        fireEvent.keyDown(bar, { key: "ArrowRight" });
        fireEvent.blur(bar);
        vi.advanceTimersByTime(100);
      });
    // The tray already shows the new quantity; the server has not been asked yet.
    expect(m.rateInputs.at(-1)).toEqual({ supplierId: 1, subtotalCents: 4200 });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(m.rateInputs.at(-1)).toEqual({
      supplierId: 1,
      subtotalCents: 16800,
    });
    const asked = new Set(m.rateInputs.map(input => input.subtotalCents));
    expect([...asked].filter(cents => cents > 0)).toEqual([4200, 16800]);
  });

  it("says Free delivery when the supplier set up no delivery zones", () => {
    m.rates = [];
    m.zones = { hasZones: false, shipsToCountry: true };
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 2 })
    );
    show("/supplies?supplier=1");
    const tray = trayOf();
    expect(within(tray).getByText("Free delivery")).toBeTruthy();
    // A$76 + nothing for delivery + A$5 minimum fee
    expect(
      within(tray).getByRole("button", {
        name: /Slide to check out, A\$81\.00/,
      })
    ).toBeTruthy();
    expect(disabled()).toBe(false);
  });

  it("never says Free delivery while a rate costs something", () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 2 })
    );
    m.zones = { hasZones: true, shipsToCountry: true };
    show("/supplies?supplier=1");
    expect(within(trayOf()).queryByText("Free delivery")).toBeNull();
  });

  it("says the supplier doesn't ship to AU and keeps checkout closed", () => {
    m.rates = [];
    m.zones = { hasZones: true, shipsToCountry: false };
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 2 })
    );
    show("/supplies?supplier=1");
    const tray = trayOf();
    expect(within(tray).getByText("Doesn’t ship to AU")).toBeTruthy();
    expect(
      within(tray).getByText(/Northside Supply doesn’t ship to AU\./)
    ).toBeTruthy();
    expect(within(tray).queryByText("Free delivery")).toBeNull();
    expect(disabled()).toBe(true);
  });

  it("shows 'In stock' for availability and 'N left' for an exact count", () => {
    m.products = [
      {
        ...products[0],
        variants: [{ ...products[0].variants[0], stockExact: 1 }],
      },
      {
        ...products[1],
        variants: [
          { ...products[1].variants[0], inventoryCount: 1, stockExact: 0 },
        ],
      },
    ];
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 1, 41: 12 })
    );
    show("/supplies?supplier=1");
    const tray = trayOf();
    expect(within(tray).getByText("3 left")).toBeTruthy();
    expect(within(tray).getByText("In stock")).toBeTruthy();
    // the available-only line keeps all 12: it is not cut to the stored 1
    expect(
      JSON.parse(sessionStorage.getItem("tattoi-supply-basket:mara:1")!)
    ).toEqual({ 11: 1, 41: 12 });
  });

  it("orders again at the full quantity where the supplier shares only availability", () => {
    m.products = products.map(p => ({
      ...p,
      variants: p.variants.map(v => ({
        ...v,
        inventoryCount: 1,
        stockExact: 0,
      })),
    }));
    m.orders = [order(12, 20)];
    show("/supplies?supplier=1");
    fireEvent.click(
      screen.getByRole("button", { name: "Add 7 to your tray, A$274.00" })
    );
    expect(
      JSON.parse(sessionStorage.getItem("tattoi-supply-basket:mara:1")!)
    ).toEqual({ 11: 5, 41: 2 });
  });

  it("refreshes delivery and stock when checkout says something changed", async () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 2 })
    );
    m.checkout = async () => {
      throw Object.assign(
        new Error("That delivery option no longer applies. Choose another."),
        { data: { code: "CONFLICT" } }
      );
    };
    show("/supplies?supplier=1");
    await act(async () => {
      fireEvent.keyDown(thumb(), { key: "Enter" });
    });
    expect(
      (
        await screen.findAllByText(
          "That delivery option no longer applies. Choose another."
        )
      ).length
    ).toBeGreaterThan(0);
    expect(m.ratesRefetch).toHaveBeenCalled();
    expect(m.productsRefetch).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("names the delivery rate checkout charged at the review", async () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 2 })
    );
    m.checkout = async () => ({ ...created, shippingRateName: "Standard" });
    show("/supplies?supplier=1");
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.keyDown(thumb(), { key: "Enter" });
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    const sheet = screen.getByRole("dialog", {
      name: "Order from Northside Supply",
    });
    expect(within(sheet).getByText("Shipping, Standard")).toBeTruthy();
  });

  it("lists a closed checkout as closed, with nothing charged, and never in flight", () => {
    m.orders = [
      order(20, 0.01, { status: "abandoned", shopifyDraftOrderId: null }),
      order(12, 3),
    ];
    show("/supplies");
    expect(
      screen.getByText("Checkout closed · Nothing was charged")
    ).toBeTruthy();
    // the status card looks past it to the recent payment
    expect(
      (document.querySelector(".tf-sup-flight") as HTMLElement | null)
        ?.textContent
    ).not.toMatch(/Checkout/);
  });
});

describe("the usual order", () => {
  const usualItem = (over: any = {}) => ({
    variantId: 11,
    productId: 1,
    title: "Dynamic Black",
    variantTitle: "240 ml",
    priceCents: 3800,
    quantity: 2,
    available: true,
    stockExact: true,
    inventoryCount: 3,
    ...over,
  });
  const liner = (over: any = {}) =>
    usualItem({
      variantId: 41,
      productId: 4,
      title: "Round Liner 3RL",
      variantTitle: "Box of 20",
      priceCents: 4200,
      quantity: 1,
      inventoryCount: 30,
      ...over,
    });
  const usualCard = () =>
    screen
      .getByRole("heading", { name: "Your usual" })
      .closest("[aria-labelledby=tf-sup-usual-title]") as HTMLElement;
  const usualThumb = () =>
    within(usualCard()).getByRole("button", { name: /Press Enter/ });
  const trayThumb = () =>
    screen.getByRole("button", { name: /Slide to check out.*Press Enter/ });
  const saves = () => m.calls.filter(c => c.path === "setUsualOrder");
  const basket = () =>
    JSON.parse(sessionStorage.getItem("tattoi-supply-basket:mara:1") || "{}");
  const rhythmOf = (over: any = {}) => ({
    supplierId: 1,
    supplierName: "Northside Supply",
    orderId: 12,
    intervalDays: 29,
    dueAt: new Date(now + 4 * DAY - 60000).toISOString(),
    due: false,
    sampleOrders: 1,
    items: [],
    basis: "chair_hours",
    coverHours: 30,
    coverFrom: "usual",
    usedHours: 18,
    bookedHours14: 12,
    ...over,
  });

  it("saves the tray as the usual order, leaving its chair hours as they were", async () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 2, 41: 1 })
    );
    show("/supplies?supplier=1");
    expect(screen.queryByRole("heading", { name: "Your usual" })).toBeNull();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Make this my usual" })
      );
    });
    expect(saves()).toHaveLength(1);
    const input = saves()[0].input;
    expect(input.supplierId).toBe(1);
    expect(
      [...input.items].sort((a: any, b: any) => a.variantId - b.variantId)
    ).toEqual([
      { variantId: 11, quantity: 2 },
      { variantId: 41, quantity: 1 },
    ]);
    // left out, the server keeps the saved figure; null would clear it
    expect("coverHours" in input).toBe(false);
    expect(
      (
        await screen.findAllByText(
          "Saved as your usual order from Northside Supply"
        )
      ).length
    ).toBeGreaterThan(0);
  });

  it("says the tray is the usual order instead of offering to save it again", () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 11: 2, 41: 1 })
    );
    m.usual = { items: [usualItem(), liner()], coverHours: null };
    show("/supplies?supplier=1");
    expect(screen.getByText("This tray is your usual order.")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Make this my usual" })
    ).toBeNull();
  });

  it("marks a sold-out line and reorders only what is in stock, within the exact count", async () => {
    m.usual = {
      items: [usualItem({ quantity: 5 }), liner({ available: false })],
      coverHours: null,
    };
    show("/supplies?supplier=1");
    const card = usualCard();
    const lines = within(card).getByRole("list", { name: "Your usual order" });
    const sold = within(lines).getByText("Sold out, left out of a reorder");
    expect(sold.closest("li")?.textContent).toContain("Round Liner 3RL");
    // 5 asked for, 3 in stock: 3 × A$38
    expect(
      within(card).getByRole("button", {
        name: /Slide to reorder your usual, A\$114\.00/,
      })
    ).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(usualThumb(), { key: "Enter" });
    });
    expect(m.calls.filter(c => c.path === "createSupplierCheckout")).toEqual([
      {
        path: "createSupplierCheckout",
        input: {
          supplierId: 1,
          items: [{ productId: 1, variantId: 11, quantity: 3 }],
        },
      },
    ]);
  });

  it("keeps the reorder slide closed when nothing in the usual is in stock", async () => {
    m.usual = {
      items: [usualItem({ available: false }), liner({ available: false })],
      coverHours: null,
    };
    show("/supplies?supplier=1");
    const thumb = usualThumb();
    expect(thumb.getAttribute("aria-label")).toMatch(
      /Nothing in your usual is in stock/
    );
    expect(
      thumb.getAttribute("aria-disabled") === "true" ||
        (thumb as HTMLButtonElement).disabled
    ).toBe(true);
    await act(async () => {
      fireEvent.keyDown(thumb, { key: "Enter" });
    });
    expect(m.calls.filter(c => c.path === "createSupplierCheckout")).toEqual(
      []
    );
  });

  /** Slides, reviews, pays in the Stripe form, hears the webhook's confirmation, then taps Done. */
  const payFrom = async (thumbOf: () => HTMLElement) => {
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.keyDown(thumbOf(), { key: "Enter" });
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Continue to secure checkout" })
    );
    m.status = { success: true, status: "paid" };
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Pay in the Stripe form" })
      );
    });
    expect(
      screen.getByRole("dialog", { name: "Payment confirmed" })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  };

  it("leaves the tray as it was after paying for a reorder of the usual", async () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 41: 4 })
    );
    m.usual = { items: [usualItem()], coverHours: null };
    show("/supplies?supplier=1");
    await payFrom(usualThumb);
    expect(m.calls.at(-1)?.input.items).toEqual([
      { productId: 1, variantId: 11, quantity: 2 },
    ]);
    expect(basket()).toEqual({ 41: 4 });
    expect(screen.getByRole("heading", { name: "Your tray" })).toBeTruthy();
  });

  it("empties the tray after paying for the tray itself", async () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 41: 4 })
    );
    m.usual = { items: [usualItem()], coverHours: null };
    show("/supplies?supplier=1");
    await payFrom(trayThumb);
    expect(m.calls.at(-1)?.input.items).toEqual([
      { productId: 4, variantId: 41, quantity: 4 },
    ]);
    expect(basket()).toEqual({});
    expect(screen.queryByRole("heading", { name: "Your tray" })).toBeNull();
  });

  it("keeps the tray when a reorder of the usual is refused, and opens no checkout", async () => {
    sessionStorage.setItem(
      "tattoi-supply-basket:mara:1",
      JSON.stringify({ 41: 4 })
    );
    m.usual = { items: [usualItem()], coverHours: null };
    m.checkout = async () => {
      throw Object.assign(new Error("Dynamic Black just sold out."), {
        data: { code: "CONFLICT" },
      });
    };
    show("/supplies?supplier=1");
    await act(async () => {
      fireEvent.keyDown(usualThumb(), { key: "Enter" });
    });
    expect(
      (await screen.findAllByText("Dynamic Black just sold out.")).length
    ).toBeGreaterThan(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(basket()).toEqual({ 41: 4 });
  });

  it("saves how many chair hours the usual lasts", async () => {
    m.usual = { items: [usualItem(), liner()], coverHours: null };
    show("/supplies?supplier=1");
    const hours = within(usualCard()).getByRole("group", {
      name: "How many chair hours your usual order lasts",
    });
    await act(async () => {
      fireEvent.click(within(hours).getByRole("button", { name: "30 h" }));
    });
    expect(saves().map(c => c.input)).toEqual([
      {
        supplierId: 1,
        items: [
          { variantId: 11, quantity: 2 },
          { variantId: 41, quantity: 1 },
        ],
        coverHours: 30,
      },
    ]);
  });

  it("saves Not sure as no figure, never as 0 hours", async () => {
    m.usual = { items: [usualItem()], coverHours: 30 };
    show("/supplies?supplier=1");
    expect(
      within(usualCard()).getByText(
        /follows the chair hours in your calendar: about 30 hours per order/
      )
    ).toBeTruthy();
    const hours = within(usualCard()).getByRole("group", {
      name: "How many chair hours your usual order lasts",
    });
    await act(async () => {
      fireEvent.click(within(hours).getByRole("button", { name: "Not sure" }));
    });
    expect(saves().map(c => c.input)).toEqual([
      {
        supplierId: 1,
        items: [{ variantId: 11, quantity: 2 }],
        coverHours: null,
      },
    ]);
    expect(
      (
        await screen.findAllByText(
          "The reorder date goes by your calendar and paid orders again"
        )
      ).length
    ).toBeGreaterThan(0);
  });

  it("says the date goes by learned chair hours when the server learned them", () => {
    m.usual = { items: [usualItem()], coverHours: null };
    m.rhythm = [rhythmOf({ coverFrom: "learned", sampleOrders: 3 })];
    show("/supplies?supplier=1");
    const card = usualCard();
    expect(
      within(card).getByText(
        "Going by the 30 chair hours your orders have lasted. Say how many it lasts to set it yourself."
      )
    ).toBeTruthy();
    expect(card.textContent).not.toMatch(/gaps between your paid orders/);
  });

  it("says the date goes by the gaps between paid orders on that basis", () => {
    m.usual = { items: [usualItem()], coverHours: null };
    m.rhythm = [
      rhythmOf({
        basis: "interval",
        coverHours: null,
        coverFrom: null,
        sampleOrders: 2,
      }),
    ];
    show("/supplies?supplier=1");
    expect(
      within(usualCard()).getByText(
        /Until then it goes by the gaps between your paid orders/
      )
    ).toBeTruthy();
  });

  it("puts the chair-hours rhythm above the shelves", () => {
    m.rhythm = [rhythmOf()];
    show("/supplies?supplier=1");
    const line = screen
      .getAllByText(
        "Reorder due in 4 days · 12 chair hours booked in the next 2 weeks"
      )
      .find(el => el.classList.contains("tf-sup-rhythm"));
    expect(line).toBeTruthy();
  });
});

describe("the directory", () => {
  it("lists suppliers and folds the order history in, opening each in place", () => {
    m.orders = [
      order(12, 3),
      order(9, 40, { status: "refunded", shopifyDraftOrderId: null }),
    ];
    show("/supplies");
    expect(
      screen.getByRole("link", { name: /Studio Box Co/ }).getAttribute("href")
    ).toBe("/shop/supplier-7");
    expect(
      screen
        .getByRole("link", { name: /Northside Supply/ })
        .getAttribute("href")
    ).toBe("/supplies?supplier=1");
    const orders = screen
      .getByRole("heading", { name: "Orders" })
      .closest(".tf-sup-orders") as HTMLElement;
    const row = within(orders).getAllByRole("button", { expanded: false })[0];
    // Northside Supply runs no store of its own, so Tattoi records the payment and passes nothing on
    expect(row.textContent).toContain("Paid");
    expect(row.textContent).not.toContain("Sent to supplier");
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(within(orders).getByText("Total paid")).toBeTruthy();
    expect(
      within(orders).getByText(
        /Payment is recorded\. Tell Northside Supply yourself/
      )
    ).toBeTruthy();
    expect(orders.textContent).not.toMatch(/passing|contact support/i);
    // no arrival date is invented: only a supplier's own estimate is ever shown
    expect(orders.textContent).not.toMatch(/arrives/i);
    expect(
      within(orders)
        .getByRole("link", { name: "Order these again" })
        .getAttribute("href")
    ).toBe("/supplies?supplier=1&reorder=12");
    expect(
      screen
        .getByRole("link", { name: "All supply orders" })
        .getAttribute("href")
    ).toBe("/supply-orders");
  });

  it("shows a checkout started in the last hour, never an old unfinished one", () => {
    m.orders = [
      order(20, 0.01, { status: "pending", shopifyDraftOrderId: null }),
      order(12, 3),
    ];
    show("/supplies");
    const card = screen
      .getByRole("heading", { name: "Checkout not finished" })
      .closest(".tf-sup-flight") as HTMLElement;
    expect(card.textContent).toContain(
      "If you closed checkout, nothing was charged."
    );
    expect(document.body.textContent).not.toMatch(
      /don.t pay again|Confirming/i
    );
  });

  it("treats a checkout left for a day as abandoned", () => {
    m.orders = [order(20, 1, { status: "pending", shopifyDraftOrderId: null })];
    show("/supplies");
    expect(
      screen.queryByRole("status", { name: /Checkout not finished/ })
    ).toBeNull();
    expect(document.querySelector(".tf-sup-flight")).toBeNull();
  });

  it("offers the supplier email switch before the first order", () => {
    m.orders = [];
    show("/supplies");
    expect(screen.getByText("No supply orders yet.")).toBeTruthy();
    expect(
      screen.getByRole("switch", {
        name: "Send paid orders to suppliers by email",
      })
    ).toBeTruthy();
  });
});

describe("supply orders", () => {
  it("opens the order a link names", () => {
    m.orders = [order(14, 1), order(12, 20)];
    show("/supply-orders?order=12");
    const open = screen
      .getAllByRole("button", { expanded: true })
      .map(b => b.textContent);
    expect(open).toHaveLength(1);
    expect(screen.getByText(/Order #12 from Northside Supply/)).toBeTruthy();
  });
});

describe("the practice tour", () => {
  it("points at labels the Supplies screen renders with the practice data", async () => {
    const state = seedPractice();
    m.suppliers = queryPracticeControl(state, "suppliers.getSuppliers", {});
    m.products = queryPracticeControl(state, "suppliers.getSupplierProducts", {
      supplierId: 1,
    });
    const steps = PRACTICE_TOURS.supplies.steps.map(
      step => new RegExp(step.target!, "i")
    );
    // as the guide reads a control: its aria-label, else its words
    const seen = (re: RegExp) =>
      Array.from(
        document.querySelectorAll<HTMLElement>("button,a[href],h2,h3")
      ).some(el =>
        re.test(el.getAttribute("aria-label") || el.textContent || "")
      );
    const loc = show("/supplies");
    expect(seen(steps[0])).toBe(true);
    act(() => loc.navigate("/supplies?supplier=1"));
    expect(seen(steps[1])).toBe(true);
    fireEvent.click(
      screen.getAllByRole("button", { name: /^Cartridge needles,/ })[0]
    );
    expect(seen(steps[2])).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /to your tray/ }));
    expect(seen(steps[3])).toBe(true);
    expect(seen(steps[4])).toBe(true);
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.keyDown(thumb(), { key: "Enter" });
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(seen(steps[5])).toBe(true);
  });
});
