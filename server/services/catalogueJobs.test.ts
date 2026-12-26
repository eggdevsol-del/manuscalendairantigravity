// @vitest-environment node
import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { catalogueTestDb } from "./catalogueTestDb";

const f = vi.hoisted(() => ({
  current: undefined as any,
  read: vi.fn(),
  shopify: vi.fn(),
  stock: vi.fn(),
  proof: vi.fn(),
  refused: vi.fn(),
}));
vi.mock("./core", () => ({
  getDb: async () => f.current.db,
  withDatabaseTransaction: (work: any) => f.current.transaction(work),
}));
vi.mock("./scraper", () => ({ readPublicStore: f.read }));
vi.mock("./storefrontImage", () => ({
  fetchStorefrontImage: async () => null,
}));
vi.mock("./shopifyCatalogue", () => ({ readShopifyCatalogue: f.shopify }));
vi.mock("./shopifyStockSync", () => ({ syncShopifyStock: f.stock }));
vi.mock("./shopifyConnectionState", () => ({
  tellShopifyRefused: f.refused,
  clearShopifyRefusal: async () => {},
}));
vi.mock("./storeProof", async original => ({
  ...(await original<any>()),
  findStoreProof: f.proof,
}));
import {
  eventsRunElsewhere,
  importStatus,
  queueCatalogueJob,
  runCatalogueJobs,
} from "./catalogueJobs";
import { ImportProblem } from "./importFailure";

const db = () => f.current.db as ReturnType<typeof catalogueTestDb>["db"];
const rows = () =>
  db()
    .select()
    .from(schema.notificationOutbox)
    .orderBy(asc(schema.notificationOutbox.id));
const products = () => db().select().from(schema.products);
const reading = {
  products: [
    {
      id: 1,
      title: "Ink",
      variants: [{ id: 2, title: "Black", price: "10", inventory_quantity: 3 }],
    },
    { id: 3, title: "No price", variants: [{ id: 4, title: "x", price: "" }] },
  ],
  leftOut: [],
  currency: "AUD",
};
const queue = (
  details: object = {
    proof: { host: "ink.example.com", method: "dns", at: "" },
  }
) =>
  queueCatalogueJob(db(), {
    eventType: "public_catalogue_import",
    merchantId: 1,
    details: { storeUrl: "https://ink.example.com", ...details },
  });
const dueNow = () =>
  db().update(schema.notificationOutbox).set({ nextAttemptAt: null });

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv("STORE_CREDENTIALS_KEY", "k".repeat(32));
  vi.spyOn(console, "error").mockImplementation(() => {});
  delete process.env.RESEND_API_KEY;
  f.current = catalogueTestDb();
  f.read.mockResolvedValue(reading);
  f.proof.mockResolvedValue(null);
  await db()
    .insert(schema.merchants)
    .values({ userId: "seller", businessName: "Ink" });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the catalogue job runner", () => {
  it("takes all catalogue jobs from the queue worker, and touches nothing else", async () => {
    expect(eventsRunElsewhere()).toHaveLength(3);
    await db()
      .insert(schema.notificationOutbox)
      .values({ eventType: "email", payloadJson: "{}" });
    expect(await runCatalogueJobs()).toBe(0);
    expect((await rows())[0]).toMatchObject({
      status: "pending",
      attemptCount: 0,
    });
  });

  it("reads the store with no transaction open, saves, and keeps what it did", async () => {
    let open = true;
    f.read.mockImplementation(async () => {
      open = f.current.inTransaction();
      const [row] = await rows();
      // nobody else can pick it up meanwhile
      expect(
        row.nextAttemptAt! > new Date().toISOString().replace("T", " ")
      ).toBe(true);
      return reading;
    });
    const { jobId } = await queue();
    expect(await runCatalogueJobs()).toBe(1);
    expect(open).toBe(false);
    expect(f.read).toHaveBeenCalledWith(
      "https://ink.example.com",
      expect.objectContaining({ currency: "AUD" })
    );
    expect(await products()).toHaveLength(1);
    expect(await importStatus(db(), 1, jobId)).toMatchObject({
      status: "complete",
      count: 1,
      message: "1 product imported.",
      result: { created: 1, skippedCount: 1 },
      skipped: [{ title: "No price" }],
    });
    // another supplier cannot see it
    expect((await importStatus(db(), 2, jobId)).error).toContain(
      "could not find that import"
    );
  });

  it("copies nothing from a store that was never shown to be theirs", async () => {
    await queue({});
    await runCatalogueJobs();
    expect(f.read).not.toHaveBeenCalled();
    expect(await importStatus(db(), 1)).toMatchObject({
      status: "failed",
      error: expect.stringContaining("could not find your code"),
    });
    await dueNow();
    expect(await runCatalogueJobs()).toBe(0);
  });

  it("tries a silent store three times, then tells the supplier once", async () => {
    f.read.mockRejectedValue(new ImportProblem("unavailable"));
    await queue();
    await runCatalogueJobs();
    expect(await importStatus(db(), 1)).toMatchObject({
      status: "syncing",
      stage: "retrying",
    });
    expect((await queue()).alreadyQueued).toBe(true);
    expect(await runCatalogueJobs()).toBe(0); // not due yet
    for (let i = 0; i < 4; i++) {
      await dueNow();
      await runCatalogueJobs();
    }
    expect(f.read).toHaveBeenCalledTimes(3);
    expect((await importStatus(db(), 1)).status).toBe("failed");
    const alerts = (await rows()).filter(
      row => row.eventType === "push_message"
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0].payloadJson).toContain("Your import did not finish");
  });

  it("saves nothing once another server has the job", async () => {
    f.read.mockImplementation(async () => {
      await db().update(schema.notificationOutbox).set({ attemptCount: 2 });
      return reading;
    });
    await queue();
    await runCatalogueJobs();
    expect(await products()).toHaveLength(0);
    expect((await rows())[0]).toMatchObject({
      status: "pending",
      attemptCount: 2,
    });
  });

  it("gives up on a job that keeps cutting its server off", async () => {
    await queue();
    await db().update(schema.notificationOutbox).set({ attemptCount: 3 });
    await runCatalogueJobs();
    expect(f.read).not.toHaveBeenCalled();
    expect((await importStatus(db(), 1)).error).toContain(
      "stopped before it finished"
    );
  });

  it("never stores what an unexpected error said", async () => {
    f.read.mockRejectedValue(
      new Error("Failed query: params: private@example.com")
    );
    await queue();
    await runCatalogueJobs();
    expect(JSON.stringify(await rows())).not.toContain("private@example.com");
  });

  it("imports a connected Shopify store and remembers it is theirs", async () => {
    await db()
      .update(schema.merchants)
      .set({ shopifyDomain: "ink.myshopify.com", shopifyToken: "saved" });
    f.shopify.mockResolvedValue(reading.products);
    await queueCatalogueJob(db(), {
      eventType: "shopify_catalogue_sync",
      merchantId: 1,
    });
    await runCatalogueJobs();
    expect((await products())[0].externalId).toBe("store:ink.myshopify.com:1");
    expect(JSON.parse((await rows())[0].payloadJson).proof).toMatchObject({
      host: "ink.myshopify.com",
      method: "shopify",
    });
  });

  it.each(["retry", "new import"])(
    "hides what Shopify dropped after an import was cut off before its last step (%s)",
    async how => {
      const item = (id: string) => ({
        id,
        title: `Ink ${id}`,
        variants: [{ id: `${id}9`, title: "Black", price: "10" }],
      });
      f.read.mockResolvedValue({
        products: [item("700000001"), item("700000002")],
        leftOut: [],
        currency: "AUD",
      });
      await queue();
      await runCatalogueJobs();
      await db().update(schema.products).set({ isActive: 1 });
      await db()
        .update(schema.merchants)
        .set({ shopifyDomain: "ink.myshopify.com", shopifyToken: "saved" });
      f.shopify.mockResolvedValue([item("700000001")]);
      const sync = () =>
        queueCatalogueJob(db(), {
          eventType: "shopify_catalogue_sync",
          merchantId: 1,
        });
      const { jobId } = await sync();
      const whole = f.current.transaction;
      let cut = false;
      f.current.transaction = async (work: any) => {
        if (cut) throw new Error("server stopped");
        const result = await whole(work);
        cut = (await products()).some(p =>
          p.externalId!.includes("myshopify")
        );
        return result;
      };
      await runCatalogueJobs();
      f.current.transaction = whole;
      expect((await products()).map(p => p.isActive)).toEqual([1, 1]);
      if (how === "retry") await dueNow();
      else {
        await db()
          .update(schema.notificationOutbox)
          .set({ status: "failed", attemptCount: 5 })
          .where(eq(schema.notificationOutbox.id, jobId));
        await sync();
      }
      await runCatalogueJobs();
      expect((await products()).map(p => [p.externalId, p.isActive])).toEqual([
        ["store:ink.myshopify.com:700000001", 1],
        ["store:ink.example.com:700000002", 0],
      ]);
    }
  );

  it.each(["public_catalogue_import", "shopify_stock_sync"] as const)(
    "closes a %s left waiting with no tries, so the next can run",
    async eventType => {
      const ask = () =>
        queueCatalogueJob(db(), { eventType, merchantId: 1, details: {} });
      await ask();
      const later = new Date(Date.now() + 60_000)
        .toISOString()
        .slice(0, 19)
        .replace("T", " ");
      await db()
        .update(schema.notificationOutbox)
        .set({ attemptCount: 5, nextAttemptAt: later });
      expect(await runCatalogueJobs()).toBe(0); // someone may still be on it
      expect((await ask()).alreadyQueued).toBe(true);
      await dueNow();
      await runCatalogueJobs();
      expect(f.read).not.toHaveBeenCalled();
      expect(f.stock).not.toHaveBeenCalled();
      expect((await rows())[0]).toMatchObject({
        status: "failed",
        attemptCount: 5,
        lastError: "import:stopped",
      });
      expect((await ask()).alreadyQueued).toBe(false);
    }
  );

  it("says the import failed when Shopify refuses and nobody can reconnect yet", async () => {
    vi.stubEnv("STORE_CREDENTIALS_KEY", "");
    await db()
      .update(schema.merchants)
      .set({ shopifyDomain: "ink.myshopify.com", shopifyToken: "saved" });
    const { ShopifyConnectionError } = await import("./shopifyAccess");
    f.shopify.mockRejectedValue(new ShopifyConnectionError("rejected"));
    await queueCatalogueJob(db(), {
      eventType: "shopify_catalogue_sync",
      merchantId: 1,
    });
    await runCatalogueJobs();
    const [alert] = (await rows()).filter(
      row => row.eventType === "push_message"
    );
    expect(alert.payloadJson).toContain("Your import did not finish");
  });

  it("asks for a reconnection, not a new import, when Shopify refuses", async () => {
    await db()
      .update(schema.merchants)
      .set({ shopifyDomain: "ink.myshopify.com", shopifyToken: "saved" });
    const { ShopifyConnectionError } = await import("./shopifyAccess");
    f.shopify.mockRejectedValue(new ShopifyConnectionError("rejected"));
    await queueCatalogueJob(db(), {
      eventType: "shopify_catalogue_sync",
      merchantId: 1,
    });
    await runCatalogueJobs();
    expect(f.refused).toHaveBeenCalledWith(1);
    expect(
      (await rows()).filter(row => row.eventType === "push_message")
    ).toHaveLength(0);
    expect((await rows())[0].attemptCount).toBe(5);
  });

  it("runs the stock check, quietly when it fails", async () => {
    f.stock.mockRejectedValue(new ImportProblem("stopped"));
    await queueCatalogueJob(db(), {
      eventType: "shopify_stock_sync",
      merchantId: 1,
    });
    await runCatalogueJobs();
    expect(f.stock).toHaveBeenCalledWith(1);
    expect(await rows()).toHaveLength(1);
    expect((await importStatus(db(), 1)).status).toBe("idle");
  });

  it("does nothing for a suspended supplier", async () => {
    await db()
      .update(schema.merchants)
      .set({ status: "suspended" })
      .where(eq(schema.merchants.id, 1));
    await queue();
    await runCatalogueJobs();
    expect(f.read).not.toHaveBeenCalled();
    expect(await rows()).toHaveLength(1);
  });
});
