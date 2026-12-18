// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("../db", () => ({ getDb: async () => ({ query: {
  suppliers: {
    findMany: async () => [{id:1,merchantId:null,name:"Legacy"},{id:2,merchantId:7,name:"Old name"},{id:3,merchantId:8,name:"Draft shop"}],
    findFirst: async () => ({id:3,merchantId:8,isActive:1}),
  },
  merchants: { findMany: async () => [{id:7,businessName:"BS Tattoo"}], findFirst: async () => ({id:8,status:"pending"}) },
  supplierProducts: { findMany: vi.fn(() => {throw Error("Draft catalogue must not be queried");}) },
} }) }));
import { suppliersRouter } from "./suppliers";
const caller = suppliersRouter.createCaller({user:{id:"artist",role:"artist"},req:{},res:{}} as any);
it("lists active merchant shops using the merchant name and preserves legacy suppliers", async () => {
 expect((await caller.getSuppliers()).map(s=>s.name)).toEqual(["Legacy","BS Tattoo"]);
});
it("hides unpublished shops from direct directory links", async () => {
 expect(await caller.getSupplier({id:3})).toBeUndefined();
 expect(await caller.getSupplierProducts({supplierId:3})).toEqual([]);
});

// lane b8-supplies-checkout: imported stock is availability only unless the import gave a count.
const scrape = vi.hoisted(() => ({
  products: [] as any[],
  variantWrites: [] as any[],
}));
vi.mock("../services/scraper", () => ({
  runStoreScraper: async () => ({
    allProducts: scrape.products,
    baseUrl: "https://inkhouse.example",
    storeName: "inkhouse",
    logoUrl: null,
  }),
}));
vi.mock("../services/core", async () => {
  const schema = await import("../../drizzle/schema");
  let nextId = 100;
  const tx = {
    query: {
      suppliers: { findFirst: async () => undefined },
      supplierProducts: { findMany: async () => [] },
    },
    insert: (table: unknown) => ({
      values: async (values: any) => {
        if (table === schema.supplierProductVariants)
          scrape.variantWrites.push(values);
        return [{ insertId: nextId++ }];
      },
    }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  };
  return { withDatabaseTransaction: async (work: any) => work(tx) };
});
it("marks a scraped count exact only when the store gave inventory_quantity", async () => {
  scrape.variantWrites = [];
  scrape.products = [
    {
      id: 1,
      title: "Cartridges",
      variants: [
        { id: 11, title: "RL3", price: "40.00", available: true },
        { id: 12, title: "RL5", price: "40.00", available: false },
        { id: 13, title: "RL7", price: "40.00", inventory_quantity: 25 },
      ],
    },
  ];
  const admin = suppliersRouter.createCaller({
    user: { id: "admin", role: "admin" },
    req: {},
    res: {},
  } as any);
  await admin.scrapeShopifyStore({ storeUrl: "inkhouse.example" });
  expect(
    scrape.variantWrites.map(v => [v.title, v.inventoryCount, v.stockExact])
  ).toEqual([
    ["RL3", 1, 0],
    ["RL5", 0, 0],
    ["RL7", 25, 1],
  ]);
});
