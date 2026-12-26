// @vitest-environment node
import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { catalogueTestDb } from "./catalogueTestDb";

const f = vi.hoisted(() => ({ current: undefined as any }));
vi.mock("./core", () => ({
  getDb: async () => f.current.db,
  withDatabaseTransaction: (work: any) => f.current.transaction(work),
}));
import { assertStoreProven, updateProducts } from "./catalogueEdits";
import {
  importCatalogue,
  needsStockCount,
  type ImportedProduct,
} from "./catalogueImport";

const db = () => f.current.db as ReturnType<typeof catalogueTestDb>["db"];
const product = (
  id: number | string,
  option: object = {},
  more: object = {}
): ImportedProduct =>
  ({
    id,
    title: `Product ${id}`,
    body_html: "<p>Sharp &amp; sterile</p>",
    images: [{ src: "http://cdn.example.com/a.jpg" }],
    variants: [
      {
        id: `${id}9`,
        title: "Size 3",
        price: "20.00",
        sku: "A",
        inventory_quantity: 4,
        ...option,
      },
    ],
    ...more,
  }) as ImportedProduct;
const saved = () =>
  db().select().from(schema.products).orderBy(asc(schema.products.id));
const options = () =>
  db()
    .select()
    .from(schema.productVariants)
    .orderBy(asc(schema.productVariants.id));
const run = (list: ImportedProduct[], host = "ink.example.com", more = {}) =>
  importCatalogue(1, "seller", host, list, more);

beforeEach(async () => {
  f.current = catalogueTestDb();
  await db()
    .insert(schema.merchants)
    .values({ userId: "seller", businessName: "Ink" });
});

describe("importing a catalogue", () => {
  it("adds products hidden, as plain words, with an https photo", async () => {
    expect(await run([product(1)])).toMatchObject({ created: 1, skipped: [] });
    expect((await saved())[0]).toMatchObject({
      externalId: "store:ink.example.com:1",
      isActive: 0,
      priceCents: 2000,
      description: "Sharp & sterile",
      imageUrl: "https://cdn.example.com/a.jpg",
    });
  });

  it("imports 99 of 100 when one is bad, and says which and why", async () => {
    const list = Array.from({ length: 100 }, (_, i) => product(i + 1));
    list[40] = product(41, { price: "0.00" });
    const result = await run(list);
    expect(result.created).toBe(99);
    expect(result.skipped).toEqual([
      { title: "Product 41", reason: "It has no price Tattoi can use." },
    ]);
  });

  it("treats oversold stock as none and shortens long names", async () => {
    await run([
      product(
        1,
        {
          inventory_quantity: -3,
          title: "x".repeat(400),
          sku: "s".repeat(300),
        },
        { title: "t".repeat(400) }
      ),
    ]);
    expect((await saved())[0].title).toHaveLength(255);
    const [option] = await options();
    expect(option).toMatchObject({ inventoryCount: 0 });
    expect(option.name).toHaveLength(255);
    expect(option.sku).toHaveLength(100);
  });

  it("keeps the supplier's price, stock, delivery and publishing on a repeat import", async () => {
    await run([product(1)]);
    await db()
      .update(schema.products)
      .set({ priceCents: 2500, shippingCents: 900, isActive: 1 });
    await db()
      .update(schema.productVariants)
      .set({ priceCents: 2500, inventoryCount: 1 });
    expect(
      await run([
        product(
          1,
          { inventory_quantity: 50, price: "30.00" },
          { title: "Renamed" }
        ),
      ])
    ).toMatchObject({ created: 0, updated: 1 });
    expect(await saved()).toMatchObject([
      { title: "Renamed", priceCents: 2500, shippingCents: 900, isActive: 1 },
    ]);
    expect(await options()).toMatchObject([
      { priceCents: 2500, inventoryCount: 1 },
    ]);
  });

  it("stops selling an option the store dropped, without deleting it", async () => {
    await run([
      product(
        1,
        {},
        {
          variants: [
            { id: "a", title: "A", price: "5", inventory_quantity: 2 },
            { id: "b", title: "B", price: "5", inventory_quantity: 7 },
          ],
        }
      ),
    ]);
    await run([product(1, { id: "a", title: "A", price: "5" })]);
    expect((await options()).map(o => o.inventoryCount)).toEqual([2, 0]);
  });

  it("leaves an option alone while the store lists it without a price, and says so", async () => {
    const both = (price: string) =>
      product(
        1,
        {},
        {
          variants: [
            { id: "a", title: "A", price: "5", inventory_quantity: 3 },
            { id: "b", title: "B", price, inventory_quantity: 7 },
          ],
        }
      );
    await run([both("5")]);
    for (const price of ["0.00", "", "call us"]) {
      const result = await run([both(price)]);
      expect(result.skipped).toEqual([
        {
          title: "Product 1, B",
          reason: "This option has no price Tattoi can use.",
        },
      ]);
      expect((await options()).map(o => o.inventoryCount)).toEqual([3, 7]);
    }
  });

  it("hides what the store no longer lists, but not what it lists and we could not read", async () => {
    await run([product(1), product(2), product(3)]);
    await db().update(schema.products).set({ isActive: 1 });
    const result = await run(
      [product(1), product(2, { price: "oops" })],
      undefined,
      {}
    );
    expect(result.hidden).toBe(1);
    expect((await saved()).map(p => p.isActive)).toEqual([1, 1, 0]);
  });

  it("saves nothing at all when no product can be read", async () => {
    await run([product(1)]);
    await db().update(schema.products).set({ isActive: 1 });
    await expect(run([product(2, { price: "" })])).rejects.toThrow(
      "import:none_readable"
    );
    expect((await saved()).map(p => p.isActive)).toEqual([1]);
  });
});

describe("one store with two names", () => {
  const long = [product("8123456789012"), product("8123456789013")];
  it("does not add products twice when Shopify is connected after an address import", async () => {
    await run(long);
    const before = await saved();
    await db()
      .update(schema.merchants)
      .set({ shopifyDomain: "ink.myshopify.com" });
    expect(await run(long, "ink.myshopify.com")).toMatchObject({
      created: 0,
      updated: 2,
    });
    const after = await saved();
    expect(after.map(p => p.id)).toEqual(before.map(p => p.id));
    expect(after[0].externalId).toBe("store:ink.myshopify.com:8123456789012");
    // and importing by address again leaves the connected store's names alone
    expect(await run(long)).toMatchObject({ created: 0, hidden: 0 });
    expect((await saved())[0].externalId).toBe(
      "store:ink.myshopify.com:8123456789012"
    );
  });
  it("recognises an older import filed under www", async () => {
    await run([product(12)]);
    await db()
      .update(schema.products)
      .set({ externalId: "store:www.ink.example.com:12" });
    expect(await run([product(12)])).toMatchObject({ created: 0, updated: 1 });
    expect(await saved()).toHaveLength(1);
  });
  it("does not mix up two WooCommerce shops that number products alike", async () => {
    await run([product(12, { id: "12" })]);
    await run([product(12, { id: "12" })], "other.example.com");
    expect(await saved()).toHaveLength(2);
  });
});

describe("stock the store does not count", () => {
  const unknown = { inventory_quantity: undefined, available: true };
  beforeEach(async () => {
    const result = await run([
      product(1, unknown),
      product(2),
      product(3, { inventory_quantity: undefined, available: false }),
    ]);
    expect(result.needCount).toBe(1);
    // these came from a store shown to be theirs
    await db()
      .insert(schema.notificationOutbox)
      .values({
        eventType: "public_catalogue_import",
        payloadJson: JSON.stringify({
          merchantId: 1,
          proof: { host: "ink.example.com" },
        }),
      });
  });
  it("is never saved as 1, and must be counted before going on sale", async () => {
    expect((await options()).map(o => o.inventoryCount)).toEqual([0, 4, 0]);
    expect(await needsStockCount(db(), [1, 2, 3])).toEqual([
      { productId: 1, variantId: 1 },
    ]);
    const result = await updateProducts("seller", {
      ids: [1, 2, 3],
      live: true,
      delivery: { free: true },
    });
    expect(result).toMatchObject({
      changed: 2,
      problems: [{ id: 1, reason: "Say how many you have." }],
    });
    expect((await saved()).map(p => p.isActive)).toEqual([0, 1, 1]);
  });
  it("uses the supplier's number for those only", async () => {
    await updateProducts("seller", {
      ids: [1, 2, 3],
      live: true,
      stockEach: 10,
      delivery: { priceCents: 950 },
    });
    expect((await options()).map(o => o.inventoryCount)).toEqual([10, 4, 0]);
    expect((await saved()).map(p => p.shippingCents)).toEqual([950, 950, 950]);
    // sold out later is sold out, not uncounted
    await db()
      .update(schema.productVariants)
      .set({ inventoryCount: 0 })
      .where(eq(schema.productVariants.id, 1));
    expect(await needsStockCount(db(), [1])).toEqual([]);
  });
});

describe("putting products on sale", () => {
  const typed = (more: object = {}) =>
    db()
      .insert(schema.products)
      .values({
        artistId: "seller",
        ownerType: "merchant",
        title: "Typed in",
        description: "",
        priceCents: 1000,
        fulfillmentType: "delivery",
        isActive: 0,
        ...more,
      });
  it("needs a delivery price or free delivery, chosen", async () => {
    await typed();
    expect(await updateProducts("seller", { ids: [1], live: true })).toEqual({
      changed: 0,
      problems: [
        {
          id: 1,
          title: "Typed in",
          reason: "Choose a delivery price or free delivery.",
        },
      ],
    });
    expect((await saved())[0].isActive).toBe(0);
    expect(
      (
        await updateProducts("seller", {
          ids: [1],
          live: true,
          delivery: { free: true },
        })
      ).changed
    ).toBe(1);
  });
  it("does not ask about delivery for pickup", async () => {
    await typed({ fulfillmentType: "pickup" });
    expect(
      (await updateProducts("seller", { ids: [1], live: true })).changed
    ).toBe(1);
  });
  it("leaves products already on sale with free delivery on sale", async () => {
    await typed({ isActive: 1 });
    expect(await updateProducts("seller", { ids: [1], live: true })).toEqual({
      changed: 1,
      problems: [],
    });
  });
  it("changes nothing when one of them is someone else's", async () => {
    await typed();
    await typed({ artistId: "other" });
    await expect(
      updateProducts("seller", {
        ids: [1, 2],
        live: true,
        delivery: { free: true },
      })
    ).rejects.toThrow("gone");
    expect((await saved()).map(p => p.isActive)).toEqual([0, 0]);
  });
  it("refuses products copied before the store was shown to be theirs", async () => {
    await run([product(1)]);
    const { changed, problems } = await updateProducts("seller", {
      ids: [1],
      live: true,
      delivery: { free: true },
    });
    expect(changed).toBe(0);
    expect(problems[0].reason).toContain("ink.example.com is your store");
    // the same rule, for screens that change one product
    const [{ externalId }] = await saved();
    await expect(assertStoreProven(db(), "seller", externalId)).rejects.toThrow(
      "ink.example.com is your store"
    );
    await assertStoreProven(db(), "seller", "csv:ink");
  });
});
