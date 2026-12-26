// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb, type MemoryDb } from "../services/testing/memoryDb";

const m = vi.hoisted(() => ({ db: null as any }));
vi.mock("../services/core", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/core")>()),
  getDb: async () => m.db,
  withDatabaseTransaction: (work: any) => m.db.transaction(work),
}));
import { storefrontRouter } from "./storefront";

const as = (id: string, role: string) =>
  storefrontRouter.createCaller({ user: { id, role }, req: {}, res: {} } as any);
const artist = as("artist", "artist");
const supplier = as("supplier", "merchant");

let db: MemoryDb;
const saved = (id = 1) => db.tables.products.find(p => p.id === id)!;
const moves = () => db.tables.stockAdjustments ?? [];
const row = (over = {}) => ({
  id: 1,
  artistId: "artist",
  ownerType: "artist",
  title: "Print",
  priceCents: 2000,
  shippingCents: 0,
  inventoryCount: 5,
  fulfillmentType: "delivery",
  imageUrl: "https://example.test/old.png",
  isActive: 1,
  ...over,
});
/** A supplier's hidden product with no delivery price. */
const hidden = (over = {}) =>
  row({ artistId: "supplier", ownerType: "merchant", isActive: 0, ...over });
const open = (products: any[], variants: any[] = []) => {
  db = memoryDb({ products, productVariants: variants });
  m.db = db.db;
};
const product = {
  id: 1,
  title: "Print",
  description: "",
  priceCents: 2000,
  inventoryCount: 5,
  fulfillmentType: "delivery" as const,
};
beforeEach(() => open([row()]));

describe("product image editing", () => {
  it("persists explicit image removal as null", async () => {
    await artist.updateProduct({ ...product, imageUrl: null });
    expect(saved().imageUrl).toBeNull();
  });
  it("preserves an existing image when an older caller omits the field", async () => {
    await artist.updateProduct({ ...product, title: "New" });
    expect(saved()).toMatchObject({
      title: "New",
      imageUrl: "https://example.test/old.png",
    });
  });
  it("rejects an invalid replacement URL before updating the product", async () => {
    await expect(
      artist.updateProduct({ ...product, imageUrl: "not-a-url" })
    ).rejects.toThrow();
    expect(db.log).toEqual([]);
  });
});

describe("stock that moved while the page was open", () => {
  it("keeps a sale made meanwhile when the count was not touched", async () => {
    open([row({ inventoryCount: 3 })]);
    await artist.updateProduct({ ...product, title: "New", expectedStock: 5 });
    expect(saved()).toMatchObject({ title: "New", inventoryCount: 3 });
  });
  it("refuses a count typed over one that moved", async () => {
    open([row({ inventoryCount: 3 })]);
    await expect(
      artist.updateProduct({
        ...product,
        inventoryCount: 9,
        expectedStock: 5,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(saved().inventoryCount).toBe(3);
  });
  it("saves the count as before for apps that do not send what they saw", async () => {
    open([row({ inventoryCount: 3 })]);
    await artist.updateProduct({ ...product, inventoryCount: 9 });
    expect(saved().inventoryCount).toBe(9);
  });
  it("adds up every option when only one was changed", async () => {
    open(
      [row()],
      [
        { id: 1, productId: 1, priceCents: 1500, inventoryCount: 2 },
        { id: 2, productId: 1, priceCents: 900, inventoryCount: 4 },
      ]
    );
    await artist.updateProduct({
      ...product,
      variants: [
        { id: 1, priceCents: 1600, inventoryCount: 7, expectedStock: 2 },
      ],
    });
    expect(saved()).toMatchObject({ inventoryCount: 11, priceCents: 900 });
  });
});

describe("free delivery", () => {
  it("must be chosen before a supplier's hidden product goes live", async () => {
    open([hidden()]);
    const edit = { ...product, isActive: true };
    await expect(supplier.updateProduct(edit)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(saved().isActive).toBe(0);
    await supplier.updateProduct({ ...edit, confirmFreeDelivery: true });
    expect(saved().isActive).toBe(1);
  });
  it("is not asked about when it is priced, live already, collected, or an artist's", async () => {
    const edit = { ...product, isActive: true };
    open([hidden()]);
    await supplier.updateProduct({ ...edit, shippingCents: 500 });
    open([hidden({ isActive: 1 })]);
    await supplier.updateProduct(edit);
    open([hidden()]);
    await supplier.updateProduct({ ...edit, fulfillmentType: "pickup" });
    open([row({ isActive: 0 })]);
    await artist.updateProduct(edit);
    expect(saved().isActive).toBe(1);
  });
});

describe("many products at once", () => {
  it("publishes, prices and stocks them together, recording the stock", async () => {
    open([hidden(), hidden({ id: 2, inventoryCount: 8 })]);
    expect(
      await supplier.bulkUpdateProducts({
        ids: [1, 2],
        publish: true,
        shippingCents: 700,
        inventoryCount: 8,
      })
    ).toMatchObject({ updated: 2 });
    for (const id of [1, 2])
      expect(saved(id)).toMatchObject({
        isActive: 1,
        shippingCents: 700,
        inventoryCount: 8,
      });
    expect(moves().map(r => [r.productId, r.adjustment])).toEqual([[1, 3]]);
  });
  it("changes none when one belongs to someone else", async () => {
    open([hidden(), row({ id: 2, artistId: "other" })]);
    await expect(
      supplier.bulkUpdateProducts({ ids: [1, 2], shippingCents: 700 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.log).toEqual([]);
  });
  it("needs a delivery price or a choice of free delivery to go live", async () => {
    open([hidden(), hidden({ id: 2, shippingCents: 500 })]);
    const change = { ids: [1, 2], publish: true };
    await expect(supplier.bulkUpdateProducts(change)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(db.log).toEqual([]);
    await supplier.bulkUpdateProducts({ ...change, confirmFreeDelivery: true });
    expect(saved().isActive).toBe(1);
  });
});

describe("adding a product by hand", () => {
  it("starts a supplier's hidden, with its options and their stock", async () => {
    open([]);
    await supplier.createProduct({
      ...product,
      isActive: true,
      variants: [
        { name: "Small", priceCents: 1500, inventoryCount: 2 },
        { name: "Large", priceCents: 2500, inventoryCount: 3, sku: "L" },
      ],
    });
    expect(saved()).toMatchObject({
      artistId: "supplier",
      ownerType: "merchant",
      isActive: 0,
      priceCents: 1500,
      inventoryCount: 5,
    });
    expect(db.tables.productVariants.map(v => [v.name, v.sku])).toEqual([
      ["Small", null],
      ["Large", "L"],
    ]);
  });
  it("puts an artist's on sale at once, as before", async () => {
    open([]);
    await artist.createProduct(product);
    expect(saved()).toMatchObject({ ownerType: "artist", isActive: 1 });
  });
  it("is refused for a client", async () => {
    await expect(
      as("client", "client").createProduct(product)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
