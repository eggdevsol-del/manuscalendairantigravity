// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import type { FileProduct } from "../../shared/productImport";
import { catalogueTestDb } from "./catalogueTestDb";

const f = vi.hoisted(() => ({ current: undefined as any }));
vi.mock("./core", () => ({
  getDb: async () => f.current.db,
  withDatabaseTransaction: (work: any) => f.current.transaction(work),
}));
import { needsStockCount } from "./catalogueImport";
import { importProductFile } from "./productCsvImport";

const db = () => f.current.db as ReturnType<typeof catalogueTestDb>["db"];
const ink = (option: object = {}, more: object = {}): FileProduct => ({
  key: "ink",
  title: "Ink",
  description: "",
  category: "",
  imageUrl: null,
  shippingCents: 950,
  options: [
    {
      key: "black",
      name: "Black",
      priceCents: 2000,
      stock: 5,
      sku: "",
      ...option,
    },
  ],
  ...more,
});
const save = (product: FileProduct, more: object = {}) =>
  importProductFile("seller", [product], {
    dryRun: false,
    replaceStock: false,
    ...more,
  });
const products = () => db().select().from(schema.products);
const options = () => db().select().from(schema.productVariants);

beforeEach(async () => {
  f.current = catalogueTestDb();
  await db()
    .insert(schema.merchants)
    .values({ userId: "seller", businessName: "Ink" });
});

it("changes nothing on a dry run", async () => {
  expect(await save(ink(), { dryRun: true })).toEqual([
    { key: "ink", title: "Ink", status: "new" },
  ]);
  expect(await products()).toEqual([]);
});
it("saves new products hidden and does not add them twice", async () => {
  await save(ink());
  expect(await save(ink({ priceCents: 2500 }))).toMatchObject([
    { status: "update" },
  ]);
  expect(await products()).toMatchObject([
    { isActive: 0, priceCents: 2500, shippingCents: 950 },
  ]);
  expect(await options()).toHaveLength(1);
});
it("keeps the count here unless asked to use the file's", async () => {
  await save(ink());
  await db().update(schema.productVariants).set({ inventoryCount: 2 });
  await save(ink({ stock: 5 }));
  expect((await options())[0].inventoryCount).toBe(2);
  await save(ink({ stock: 5 }), { replaceStock: true });
  expect((await options())[0].inventoryCount).toBe(5);
  await save(ink({ stock: null }), { replaceStock: true });
  expect((await options())[0].inventoryCount).toBe(5);
});
it("does not read an empty delivery price as free", async () => {
  await save(ink());
  await save(ink({}, { shippingCents: null }));
  expect((await products())[0].shippingCents).toBe(950);
});
it("asks for a count when the file has none", async () => {
  await save(ink({ stock: null }));
  expect((await options())[0].inventoryCount).toBe(0);
  expect(await needsStockCount(db(), [1])).toHaveLength(1);
});
it("leaves alone a product with the same name from somewhere else, and other suppliers' ones", async () => {
  const other = {
    description: "",
    priceCents: 1,
    ownerType: "merchant" as const,
    externalId: "csv:ink",
  };
  await db()
    .insert(schema.products)
    .values({ ...other, artistId: "someone", title: "Ink" });
  expect(await save(ink())).toMatchObject([{ status: "new" }]);
  await db()
    .insert(schema.products)
    .values({ ...other, artistId: "seller", title: "SOAP", externalId: null });
  expect(await save(ink({}, { key: "soap", title: "Soap" }))).toMatchObject([
    { status: "exists" },
  ]);
  expect(await products()).toHaveLength(3);
});
it("refuses a suspended supplier", async () => {
  await db().update(schema.merchants).set({ status: "suspended" });
  await expect(save(ink())).rejects.toThrow("suspended");
});
