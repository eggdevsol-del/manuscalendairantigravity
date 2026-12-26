// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { catalogueTestDb } from "../services/catalogueTestDb";

const f = vi.hoisted(() => ({ current: undefined as any, picture: vi.fn() }));
vi.mock("../services/core", async original => ({
  ...(await original<any>()),
  getDb: async () => f.current.db,
  withDatabaseTransaction: (work: any) => f.current.transaction(work),
}));
vi.mock("../db", () => ({ getDb: async () => f.current.db, getUserByEmail: vi.fn() }));
vi.mock("../services/storefrontImage", () => ({ fetchStorefrontImage: f.picture }));
import { merchantAuthRouter } from "./merchantAuth";

const db = () => f.current.db as ReturnType<typeof catalogueTestDb>["db"];
const publish = (published = true, role = "merchant") =>
  merchantAuthRouter
    .createCaller({ user: { id: "supplier", role }, req: {}, res: {} } as any)
    .setStorePublished({ published });
const add = (isActive: number, externalId: string | null = null) =>
  db().insert(schema.products).values({
    artistId: "supplier", ownerType: "merchant", title: "Ink", description: "",
    priceCents: 1000, isActive, externalId,
  });
const list = (isActive = 1) =>
  db().insert(schema.suppliers).values({ merchantId: 7, name: "BS Tattoo", isActive });
const merchant = async () => (await db().select().from(schema.merchants))[0];
const listings = () => db().select().from(schema.suppliers);
const live = async () => (await db().select().from(schema.products)).map(p => p.isActive);

beforeEach(async () => {
  f.current = catalogueTestDb();
  f.picture.mockReset().mockResolvedValue(null);
  await db().insert(schema.merchants).values({ id: 7, userId: "supplier", businessName: "BS Tattoo", status: "pending" });
});

describe("opening a supplier's store", () => {
  it("lists the store and leaves hidden products hidden", async () => {
    await add(1);
    await add(0);
    await publish();
    expect(await listings()).toMatchObject([{ merchantId: 7, name: "BS Tattoo", isActive: 1 }]);
    expect((await merchant()).status).toBe("active");
    expect(await live()).toEqual([1, 0]);
  });
  it("needs one product on sale first", async () => {
    await add(0);
    await expect(publish()).rejects.toThrow("Publish at least one product first");
    expect((await merchant()).status).toBe("pending");
  });
  it("needs proof for products copied from a store address, the first time only", async () => {
    await add(1, "store:ink.example.com:1");
    await expect(publish()).rejects.toThrow("Show that ink.example.com is your store");
    expect(await listings()).toEqual([]);
    // one that has already opened is not asked again
    await list();
    await publish();
    expect((await merchant()).status).toBe("active");
    expect(await listings()).toHaveLength(1);
  });
  it("fetches the store's picture before anything is locked", async () => {
    await add(1, "store:ink.example.com:1");
    await list();
    let locked = true;
    f.picture.mockImplementation(async () => {
      locked = f.current.inTransaction();
      return "https://ink.example.com/logo.png";
    });
    await publish();
    expect(locked).toBe(false);
    expect((await listings())[0].logoUrl).toBe("https://ink.example.com/logo.png");
  });
  it("closes without touching the listing or products", async () => {
    await add(1);
    await publish();
    await publish(false);
    expect((await merchant()).status).toBe("pending");
    expect(await listings()).toHaveLength(1);
    expect(await live()).toEqual([1]);
  });
  it("cannot undo a suspension or Tattoi's removal", async () => {
    await add(1);
    await list(0);
    await expect(publish()).rejects.toThrow("taken down by Tattoi");
    await db().update(schema.merchants).set({ status: "suspended" });
    await expect(publish()).rejects.toThrow("suspended");
  });
  it("is for suppliers only", async () => {
    await expect(publish(true, "artist")).rejects.toThrow("Merchant access required");
  });
});
