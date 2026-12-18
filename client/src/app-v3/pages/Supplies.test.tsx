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
  DotsCheckout: ({ amountCents }: { amountCents: number }) => (
    <p>Stripe payment form for {amountCents}</p>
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
      getSupplierOrderStatus: query(() => ({
        success: false,
        status: "pending",
      })),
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
