// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as schema from "../../drizzle/schema";

const dialect = new MySqlDialect();
const DAY = 86400000;

/**
 * A small in-memory database for the usual order: each read is answered from the rows below by the
 * parameters of its where clause, and each write changes them, so set-then-get round-trips are real.
 */
const m = vi.hoisted(() => ({
  suppliers: [] as { id: number; isActive: number; name?: string }[],
  products: [] as { id: number; supplierId: number; title: string }[],
  variants: [] as {
    id: number;
    supplierProductId: number;
    title: string;
    priceCents: number;
    inventoryCount: number;
    stockExact: number;
  }[],
  headers: new Map<string, { coverHours: number | null; updatedAt: Date }>(),
  items: [] as {
    id: number;
    artistId: string;
    supplierId: number;
    variantId: number;
    quantity: number;
  }[],
  orders: [] as any[],
  appointments: [] as {
    artistId: string;
    startTime: string;
    endTime: string;
    status: string;
  }[],
  writes: [] as { op: string; table: unknown; values?: any; set?: any }[],
  reads: [] as {
    table: unknown;
    params: unknown[];
    sql: string;
    joins: unknown[];
  }[],
  nextId: 1,
  transactions: 0,
}));

const paramsOf = (where: any) => {
  const { sql, params } = dialect.sqlToQuery(where);
  return { sql, params };
};

function answer(table: unknown, where: any, joins: unknown[] = []): any[] {
  const { sql, params } = paramsOf(where);
  m.reads.push({ table, params, sql, joins });
  if (table === schema.suppliers) {
    const [id] = params as number[];
    return m.suppliers
      .filter(s => s.id === id)
      .map(s => ({ id: s.id, isActive: s.isActive }));
  }
  if (table === schema.supplierProductVariants) {
    // the ownership join: variant ids, then the supplier
    const ids = params.slice(0, -1) as number[];
    const supplierId = params[params.length - 1] as number;
    return m.variants
      .filter(
        v =>
          ids.includes(v.id) &&
          m.products.find(p => p.id === v.supplierProductId)?.supplierId ===
            supplierId
      )
      .map(v => ({ id: v.id }));
  }
  if (table === schema.supplierUsualOrders) {
    const [artistId, supplierId] = params as [string, number?];
    return [...m.headers]
      .filter(([key]) =>
        supplierId === undefined
          ? key.startsWith(`${artistId}|`)
          : key === `${artistId}|${supplierId}`
      )
      .map(([key, h]) => ({
        supplierId: Number(key.split("|")[1]),
        coverHours: h.coverHours,
      }));
  }
  if (table === schema.supplierUsualItems) {
    const [artistId, supplierId, productSupplierId] = params as [
      string,
      number,
      number,
    ];
    return m.items
      .filter(i => i.artistId === artistId && i.supplierId === supplierId)
      .sort((a, b) => a.id - b.id)
      .flatMap(i => {
        const v = m.variants.find(x => x.id === i.variantId);
        const p = v && m.products.find(x => x.id === v.supplierProductId);
        return v && p && p.supplierId === productSupplierId
          ? [
              {
                variantId: i.variantId,
                quantity: i.quantity,
                productId: p.id,
                title: p.title,
                variantTitle: v.title,
                priceCents: v.priceCents,
                inventoryCount: v.inventoryCount,
                stockExact: v.stockExact,
              },
            ]
          : [];
      });
  }
  if (table === schema.appointments) {
    const [artistId, s1, s2, from, to] = params as string[];
    return m.appointments.filter(
      a =>
        a.artistId === artistId &&
        [s1, s2].includes(a.status) &&
        a.startTime >= from &&
        a.startTime < to
    );
  }
  throw new Error("unexpected read");
}

const selectChain = () => {
  let table: unknown;
  let where: any;
  const joins: unknown[] = [];
  const chain: any = {
    from: (t: unknown) => {
      table = t;
      return chain;
    },
    innerJoin: (t: unknown) => {
      joins.push(t);
      return chain;
    },
    where: (w: any) => {
      where = w;
      return chain;
    },
    orderBy: () => chain,
    then: (resolve: any, reject: any) => {
      try {
        resolve(answer(table, where, joins));
      } catch (error) {
        reject(error);
      }
    },
  };
  return chain;
};

const db = {
  select: () => selectChain(),
  insert: (table: unknown) => ({
    values: (values: any) => {
      if (table === schema.supplierUsualOrders)
        return {
          onDuplicateKeyUpdate: async ({ set }: { set: any }) => {
            m.writes.push({ op: "upsert", table, values, set });
            const key = `${values.artistId}|${values.supplierId}`;
            const had = m.headers.get(key);
            m.headers.set(
              key,
              had
                ? { ...had, ...set }
                : { coverHours: values.coverHours, updatedAt: values.updatedAt }
            );
          },
        };
      m.writes.push({ op: "insert", table, values });
      for (const row of values as any[]) {
        if (
          m.items.some(
            i =>
              i.artistId === row.artistId &&
              i.supplierId === row.supplierId &&
              i.variantId === row.variantId
          )
        )
          return Promise.reject(new Error("Duplicate entry usual_item_unique"));
        m.items.push({ id: m.nextId++, ...row });
      }
      return Promise.resolve([{ insertId: m.nextId - 1 }]);
    },
  }),
  delete: (table: unknown) => ({
    where: async (where: any) => {
      const { params } = paramsOf(where);
      m.writes.push({ op: "delete", table, values: params });
      const [artistId, supplierId] = params as [string, number];
      m.items = m.items.filter(
        i => !(i.artistId === artistId && i.supplierId === supplierId)
      );
    },
  }),
  query: {
    suppliers: {
      findFirst: async ({ where }: any) => {
        const [id] = paramsOf(where).params as number[];
        return m.suppliers.find(s => s.id === id);
      },
    },
    supplierOrders: {
      findMany: async ({ where }: any) => {
        const [artistId] = paramsOf(where).params as string[];
        return m.orders.filter(o => o.artistId === artistId);
      },
    },
  },
};
vi.mock("../db", () => ({ getDb: async () => db }));
vi.mock("../services/core", () => ({
  withDatabaseTransaction: async (work: any) => {
    m.transactions++;
    return work(db);
  },
}));
vi.mock("../services/stripe", () => ({
  stripe: { checkout: { sessions: { retrieve: vi.fn(), expire: vi.fn() } } },
  createSupplierCheckoutSession: vi.fn(),
  getOrCreateStripeCustomer: vi.fn(),
}));
vi.mock("../services/exchangeRate", () => ({
  getExchangeRate: async () => 1,
  convertCents: async (c: number) => c,
  currencyForCountry: () => "AUD",
}));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: async () => "free",
}));

import { supplierOrdersRouter, USUAL_NOT_IN_CATALOGUE } from "./supplierOrders";

const caller = (id = "ada", role = "artist") =>
  supplierOrdersRouter.createCaller({
    user: { id, role },
    req: {},
    res: {},
  } as any);
const codeOf = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error: any) {
    return { code: error.code, message: error.message };
  }
  return null;
};

beforeEach(() => {
  m.suppliers = [
    { id: 2, isActive: 1, name: "Ink House" },
    { id: 3, isActive: 1, name: "Needle Co" },
    { id: 4, isActive: 0, name: "Closed Supply" },
  ];
  m.products = [
    { id: 5, supplierId: 2, title: "Cartridges" },
    { id: 6, supplierId: 2, title: "Black ink" },
    { id: 7, supplierId: 3, title: "Gloves" },
    { id: 8, supplierId: 4, title: "Old stock" },
  ];
  m.variants = [
    {
      id: 11,
      supplierProductId: 5,
      title: "RL3",
      priceCents: 4000,
      inventoryCount: 6,
      stockExact: 1,
    },
    {
      id: 12,
      supplierProductId: 5,
      title: "RL5",
      priceCents: 4200,
      inventoryCount: 0,
      stockExact: 0,
    },
    {
      id: 13,
      supplierProductId: 6,
      title: "240 ml",
      priceCents: 3800,
      inventoryCount: 1,
      stockExact: 0,
    },
    {
      id: 21,
      supplierProductId: 7,
      title: "Medium",
      priceCents: 2200,
      inventoryCount: 9,
      stockExact: 1,
    },
    {
      id: 31,
      supplierProductId: 8,
      title: "Each",
      priceCents: 100,
      inventoryCount: 4,
      stockExact: 1,
    },
  ];
  m.headers = new Map();
  m.items = [];
  m.orders = [];
  m.appointments = [];
  m.writes = [];
  m.reads = [];
  m.nextId = 1;
  m.transactions = 0;
});

describe("the usual supply order", () => {
  it("saves and reads back the same order, priced from today's catalogue, out-of-stock options flagged", async () => {
    expect(
      await caller().setUsualOrder({
        supplierId: 2,
        items: [
          { variantId: 11, quantity: 3 },
          { variantId: 12, quantity: 2 },
          { variantId: 13, quantity: 1 },
        ],
        coverHours: 40,
      })
    ).toEqual({ saved: 3 });
    expect(m.transactions).toBe(1);
    expect(await caller().getUsualOrder({ supplierId: 2 })).toEqual({
      coverHours: 40,
      items: [
        {
          variantId: 11,
          productId: 5,
          title: "Cartridges",
          variantTitle: "RL3",
          priceCents: 4000,
          quantity: 3,
          available: true,
          stockExact: true,
          inventoryCount: 6,
        },
        {
          variantId: 12,
          productId: 5,
          title: "Cartridges",
          variantTitle: "RL5",
          priceCents: 4200,
          quantity: 2,
          available: false,
          stockExact: false,
          inventoryCount: 0,
        },
        {
          variantId: 13,
          productId: 6,
          title: "Black ink",
          variantTitle: "240 ml",
          priceCents: 3800,
          quantity: 1,
          available: true,
          stockExact: false,
          inventoryCount: 1,
        },
      ],
    });
  });

  it("is empty until the artist saves one", async () => {
    expect(await caller().getUsualOrder({ supplierId: 2 })).toEqual({
      items: [],
      coverHours: null,
    });
  });

  it("writes the header first, so a second save waits on its row lock, then replaces the items", async () => {
    await caller().setUsualOrder({
      supplierId: 2,
      items: [{ variantId: 11, quantity: 3 }],
    });
    expect(m.writes.map(w => [w.op, w.table])).toEqual([
      ["upsert", schema.supplierUsualOrders],
      ["delete", schema.supplierUsualItems],
      ["insert", schema.supplierUsualItems],
    ]);
    // the delete is bound to this artist and supplier only
    expect(m.writes[1].values).toEqual(["ada", 2]);
  });

  it("replaces the whole set: lines left out are gone, and the cover hours stay unless sent", async () => {
    await caller().setUsualOrder({
      supplierId: 2,
      items: [
        { variantId: 11, quantity: 3 },
        { variantId: 13, quantity: 1 },
      ],
      coverHours: 30,
    });
    await caller().setUsualOrder({
      supplierId: 2,
      items: [{ variantId: 12, quantity: 5 }],
    });
    let read = await caller().getUsualOrder({ supplierId: 2 });
    expect(read.items.map(i => [i.variantId, i.quantity])).toEqual([[12, 5]]);
    expect(read.coverHours).toBe(30);
    // null clears the hours; an empty list clears the lines
    await caller().setUsualOrder({
      supplierId: 2,
      items: [],
      coverHours: null,
    });
    read = await caller().getUsualOrder({ supplierId: 2 });
    expect(read).toEqual({ items: [], coverHours: null });
  });

  it("gives the same result when a save is sent twice", async () => {
    const save = () =>
      caller().setUsualOrder({
        supplierId: 2,
        items: [{ variantId: 11, quantity: 4 }],
        coverHours: 25,
      });
    await save();
    await save();
    expect(m.items).toHaveLength(1);
    expect(await caller().getUsualOrder({ supplierId: 2 })).toMatchObject({
      coverHours: 25,
      items: [{ variantId: 11, quantity: 4 }],
    });
  });

  it("refuses an option from another supplier's catalogue, and writes nothing", async () => {
    const refused = await codeOf(
      caller().setUsualOrder({
        supplierId: 2,
        items: [
          { variantId: 11, quantity: 1 },
          { variantId: 21, quantity: 1 },
        ],
      })
    );
    expect(refused).toEqual({
      code: "BAD_REQUEST",
      message: USUAL_NOT_IN_CATALOGUE,
    });
    expect(m.writes).toEqual([]);
    // the check is a join on the supplier's own products
    const check = m.reads.find(r => r.table === schema.supplierProductVariants);
    expect(check?.joins).toEqual([schema.supplierProducts]);
    expect(check?.sql).toContain("`supplierProducts`.`supplierId` = ?");
    expect(check?.params).toEqual([11, 21, 2]);
  });

  it("refuses an option that no longer exists", async () => {
    expect(
      await codeOf(
        caller().setUsualOrder({
          supplierId: 2,
          items: [{ variantId: 999, quantity: 1 }],
        })
      )
    ).toMatchObject({ code: "BAD_REQUEST" });
    expect(m.writes).toEqual([]);
  });

  it("refuses a supplier that stopped selling, or one that does not exist, and writes nothing", async () => {
    for (const supplierId of [4, 404])
      expect(
        await codeOf(
          caller().setUsualOrder({
            supplierId,
            items: [{ variantId: 31, quantity: 1 }],
          })
        )
      ).toEqual({
        code: "NOT_FOUND",
        message: "This supplier is no longer available for new orders.",
      });
    expect(m.writes).toEqual([]);
  });

  it("flags every line unavailable once the supplier stops selling", async () => {
    await caller().setUsualOrder({
      supplierId: 2,
      items: [{ variantId: 11, quantity: 1 }],
    });
    m.suppliers[0].isActive = 0;
    const read = await caller().getUsualOrder({ supplierId: 2 });
    expect(read.items).toMatchObject([{ variantId: 11, available: false }]);
  });

  it("keeps each artist's usual order to themselves", async () => {
    await caller("ada").setUsualOrder({
      supplierId: 2,
      items: [{ variantId: 11, quantity: 3 }],
      coverHours: 40,
    });
    expect(await caller("bo").getUsualOrder({ supplierId: 2 })).toEqual({
      items: [],
      coverHours: null,
    });
    // every read is bound to the signed-in artist
    for (const read of m.reads.filter(
      r =>
        r.table === schema.supplierUsualItems ||
        r.table === schema.supplierUsualOrders
    ))
      expect(read.params[0]).toMatch(/^(ada|bo)$/);
    expect(
      m.reads
        .filter(r => r.table === schema.supplierUsualItems)
        .map(r => r.params[0])
    ).toEqual(["bo"]);
    // a save by another artist leaves the first one's order as it was
    await caller("bo").setUsualOrder({
      supplierId: 2,
      items: [{ variantId: 13, quantity: 1 }],
    });
    expect(await caller("ada").getUsualOrder({ supplierId: 2 })).toMatchObject({
      coverHours: 40,
      items: [{ variantId: 11, quantity: 3 }],
    });
  });

  it("is for artists only", async () => {
    expect(
      await codeOf(caller("cy", "user").getUsualOrder({ supplierId: 2 }))
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await codeOf(
        caller("cy", "user").setUsualOrder({ supplierId: 2, items: [] })
      )
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(m.writes).toEqual([]);
  });

  it("refuses malformed orders before reading anything", async () => {
    const bad = [
      { supplierId: 2, items: [{ variantId: 11, quantity: 0 }] },
      { supplierId: 2, items: [{ variantId: 11, quantity: 10001 }] },
      {
        supplierId: 2,
        items: [
          { variantId: 11, quantity: 1 },
          { variantId: 11, quantity: 2 },
        ],
      },
      {
        supplierId: 2,
        items: Array.from({ length: 101 }, (_, i) => ({
          variantId: i + 1,
          quantity: 1,
        })),
      },
      { supplierId: 2, items: [], coverHours: 0 },
      { supplierId: 2, items: [], coverHours: 2001 },
      { supplierId: 2, items: [], coverHours: 1.5 },
    ];
    for (const input of bad)
      expect(
        await codeOf(caller().setUsualOrder(input as any)),
        JSON.stringify(input).slice(0, 80)
      ).toMatchObject({ code: "BAD_REQUEST" });
    expect(m.reads).toEqual([]);
    expect(m.writes).toEqual([]);
  });
});

describe("reorder suggestions from chair hours", () => {
  const now = Date.now();
  const utc = (ms: number) =>
    new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  const paid = (id: number, daysAgo: number, supplierId = 2) => ({
    id,
    artistId: "ada",
    supplierId,
    status: "paid",
    createdAt: new Date(now - daysAgo * DAY),
    supplier: { name: "Ink House", isActive: 1 },
    items: [
      {
        supplierProductId: 5,
        variantId: 11,
        productTitle: "Cartridges",
        variantTitle: "RL3",
        quantity: 3,
      },
    ],
  });
  const sitting = (
    daysFromNow: number,
    hours: number,
    status = "confirmed"
  ) => {
    const start = now + daysFromNow * DAY;
    return {
      artistId: "ada",
      startTime: utc(start),
      endTime: utc(start + hours * 3600000),
      status,
    };
  };

  it("dates one paid order from the usual order's hours and the sittings booked", async () => {
    m.orders = [paid(70, 10)];
    m.headers.set("ada|2", { coverHours: 12, updatedAt: new Date() });
    m.appointments = [
      sitting(-8, 4, "completed"),
      sitting(-3, 4, "cancelled"),
      sitting(2, 4),
      sitting(5, 4),
      sitting(9, 4),
      // another artist's sitting is never read
      { ...sitting(1, 8), artistId: "bo" },
    ];
    const [r] = await caller().getReorderRecommendations();
    expect(r).toMatchObject({
      supplierId: 2,
      orderId: 70,
      basis: "chair_hours",
      coverHours: 12,
      coverFrom: "usual",
      usedHours: 4,
      bookedHours14: 12,
      due: false,
    });
    expect(Math.round((+new Date(r.dueAt) - now) / DAY)).toBe(5);
    const read = m.reads.find(x => x.table === schema.appointments)!;
    expect(read.params.slice(0, 3)).toEqual(["ada", "confirmed", "completed"]);
    // from the oldest relevant order to 60 days ahead
    expect(read.params[3]).toBe(utc(now - 10 * DAY));
    expect(
      Math.round(
        (Date.parse(`${read.params[4]}Z`.replace(" ", "T")) - now) / DAY
      )
    ).toBe(60);
  });

  it("keeps the interval suggestion when there are no cover hours to go by", async () => {
    m.orders = [paid(70, 10), paid(60, 24)];
    const [r] = await caller().getReorderRecommendations();
    expect(r).toMatchObject({ basis: "interval", intervalDays: 14 });
  });

  it("gives nothing for one paid order without cover hours, and reads no sittings without paid orders", async () => {
    m.orders = [paid(70, 10)];
    expect(await caller().getReorderRecommendations()).toEqual([]);
    m.orders = [];
    m.reads = [];
    expect(await caller().getReorderRecommendations()).toEqual([]);
    expect(m.reads).toEqual([]);
  });

  it("leaves out suppliers that stopped selling", async () => {
    m.orders = [
      { ...paid(70, 10), supplier: { name: "Ink House", isActive: 0 } },
    ];
    m.headers.set("ada|2", { coverHours: 12, updatedAt: new Date() });
    expect(await caller().getReorderRecommendations()).toEqual([]);
  });
});
