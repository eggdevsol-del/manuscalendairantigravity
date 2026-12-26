// @vitest-environment node
/** Putting an imported product on sale from the edit form: the same proof and count as the list asks for. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { importCatalogue } from "../services/catalogueImport";
import { catalogueTestDb } from "../services/catalogueTestDb";

const f = vi.hoisted(() => ({ current: undefined as any }));
vi.mock("../services/core", async original => ({
  ...(await original<typeof import("../services/core")>()),
  getDb: async () => f.current.db,
  withDatabaseTransaction: (work: any) => f.current.transaction(work),
}));
import { storefrontRouter } from "./storefront";

const db = () => f.current.db;
const supplier = storefrontRouter.createCaller({
  user: { id: "seller", role: "merchant" },
  req: {},
  res: {},
} as any);
const prove = () =>
  db()
    .insert(schema.notificationOutbox)
    .values({
      eventType: "public_catalogue_import",
      status: "sent",
      payloadJson: JSON.stringify({
        merchantId: 1,
        proof: { host: "ink.example.com", method: "homepage" },
      }),
    });
/** One product with one option; `stock` left out means the store only said "in stock". */
async function imported(stock?: number) {
  await importCatalogue(1, "seller", "ink.example.com", [
    {
      id: 1,
      title: "Needles",
      body_html: "",
      images: [],
      variants: [
        {
          id: "19",
          title: "Size 3",
          price: "20.00",
          available: true,
          inventory_quantity: stock,
        },
      ],
    } as any,
  ]);
}
const goLive = async (inventoryCount: number, isActive = true) => {
  const [option] = await db().select().from(schema.productVariants);
  return supplier.updateProduct({
    id: 1,
    title: "Needles",
    description: "",
    priceCents: 2000,
    shippingCents: 500,
    inventoryCount,
    fulfillmentType: "delivery",
    isActive,
    variants: [{ id: option.id, priceCents: 2000, inventoryCount }],
  });
};
const live = async () =>
  (await db().select().from(schema.products))[0].isActive;

beforeEach(async () => {
  f.current = catalogueTestDb();
  await db()
    .insert(schema.merchants)
    .values({ userId: "seller", businessName: "Ink" });
});

describe("an imported product going on sale from the edit form", () => {
  it("needs the store to be shown as theirs", async () => {
    await imported(4);
    await expect(goLive(4)).rejects.toThrow("Show that ink.example.com is");
    await expect(
      supplier.bulkUpdateProducts({ ids: [1], publish: true, shippingCents: 5 })
    ).rejects.toThrow("Show that ink.example.com is");
    expect(await live()).toBe(0);
    await prove();
    await goLive(4);
    expect(await live()).toBe(1);
  });
  it("needs a count when the store gave none", async () => {
    await imported();
    await prove();
    await expect(goLive(0)).rejects.toThrow("Say how many you have.");
    await expect(
      supplier.bulkUpdateProducts({ ids: [1], publish: true, shippingCents: 5 })
    ).rejects.toThrow("Say how many you have.");
    expect(await live()).toBe(0);
    await goLive(6);
    expect(await live()).toBe(1);
  });
  it("can be edited while hidden, and stays on sale once it is", async () => {
    await imported(4);
    await goLive(4, false);
    await db().update(schema.products).set({ isActive: 1 });
    await goLive(4);
    expect(await live()).toBe(1);
  });
});
