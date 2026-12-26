// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { catalogueTestDb } from "./catalogueTestDb";

const f = vi.hoisted(() => ({
  current: undefined as any,
  page: vi.fn(),
  txt: vi.fn(),
}));
vi.mock("./core", () => ({
  getDb: async () => f.current.db,
  withDatabaseTransaction: (work: any) => f.current.transaction(work),
}));
vi.mock("../db", () => ({
  getDb: async () => f.current.db,
  getUserByEmail: vi.fn(),
}));
vi.mock("node:dns/promises", async original => {
  const real = await original<any>();
  return {
    ...real,
    default: { ...real, resolveTxt: f.txt },
    resolveTxt: f.txt,
  };
});
vi.mock("./publicStoreFetch", async original => ({
  ...(await original<any>()),
  publicStoreFetch: f.page,
}));
import { catalogueRouter } from "../routers/catalogue";
import { merchantAuthRouter } from "../routers/merchantAuth";

const db = () => f.current.db as ReturnType<typeof catalogueTestDb>["db"];
const as = (id: string, role = "merchant") =>
  ({ user: { id, role }, req: {}, res: {} }) as any;
const supplier = (id = "one") => catalogueRouter.createCaller(as(id));
const jobs = async () =>
  (await db().select().from(schema.notificationOutbox)).map(row =>
    JSON.parse(row.payloadJson)
  );
const ask = (id = "one", storeUrl = "www.Ink.example.com/collections/all") =>
  supplier(id).importStore({ storeUrl, confirmsRights: true });
const codeFor = async (id = "one") =>
  (await supplier(id).storeProofSteps({ storeUrl: "ink.example.com" })).code;
const homepage = (html: string) =>
  f.page.mockImplementation(async () => new Response(html));

let next = 1;
beforeEach(async () => {
  vi.resetAllMocks();
  f.current = catalogueTestDb();
  f.txt.mockRejectedValue(new Error("ENODATA"));
  homepage("<html>Welcome</html>");
  // new ids each time: checks are counted per supplier
  for (const userId of ["one", "two"])
    await db()
      .insert(schema.merchants)
      .values({ id: next++, userId, businessName: userId });
});

describe("importing from a store's address", () => {
  it("copies nothing until the code is on the store", async () => {
    await expect(ask()).rejects.toThrow(await codeFor());
    homepage(`<footer>${await codeFor("two")}</footer>`);
    await expect(ask()).rejects.toThrow("Show that this store is yours");
    homepage(`<footer>${await codeFor()}extra</footer>`);
    await expect(ask()).rejects.toThrow("Show that this store is yours");
    expect(await jobs()).toEqual([]);
  });

  it("starts once the code is on the homepage, and keeps the proof and the tick", async () => {
    homepage(`<footer>${await codeFor()}</footer>`);
    expect(await ask()).toMatchObject({
      alreadyQueued: false,
      storeUrl: "https://www.ink.example.com",
    });
    expect(f.page).toHaveBeenCalledWith(
      "https://www.ink.example.com",
      expect.anything()
    );
    expect((await jobs())[0]).toMatchObject({
      proof: {
        host: "ink.example.com",
        method: "homepage",
        rights: { userId: "one" },
      },
    });
    // a second tap joins the first, and the code is not needed again
    homepage("");
    expect((await ask()).alreadyQueued).toBe(true);
    expect(await jobs()).toHaveLength(1);
    expect(
      (await supplier().storeProofSteps({ storeUrl: "ink.example.com" })).proven
    ).toBe(true);
  });

  it("accepts the code in DNS, without opening the store", async () => {
    const code = await codeFor();
    f.txt.mockImplementation(async (name: string) =>
      name === "_tattoi.ink.example.com" ? [[code]] : [["v=spf1"]]
    );
    await ask();
    expect(f.page).not.toHaveBeenCalled();
    expect((await jobs())[0].proof.method).toBe("dns");
  });

  it("refuses a store another supplier has shown to be theirs", async () => {
    homepage(`${await codeFor()} ${await codeFor("two")}`);
    await ask();
    await expect(ask("two")).rejects.toThrow("Another supplier");
    expect(await jobs()).toHaveLength(1);
  });

  it("refuses private addresses, plain numbers and a missing tick", async () => {
    for (const url of [
      "http://127.0.0.1",
      "8.8.8.8",
      "shop.internal",
      "https://u:p@ink.example.com",
    ])
      await expect(ask("one", url)).rejects.toThrow("public web address");
    await expect(
      supplier().importStore({
        storeUrl: "ink.example.com",
        confirmsRights: false,
      } as any)
    ).rejects.toThrow();
    expect(f.page).not.toHaveBeenCalled();
  });

  it("is for suppliers only", async () => {
    await expect(
      catalogueRouter
        .createCaller(as("one", "artist"))
        .importStore({ storeUrl: "ink.example.com", confirmsRights: true })
    ).rejects.toThrow("Merchant access required");
  });

  it("slows down someone guessing", async () => {
    for (let i = 0; i < 6; i++)
      await expect(ask()).rejects.toThrow("Show that");
    await expect(ask()).rejects.toThrow("Wait a minute");
    expect(f.page).toHaveBeenCalledTimes(6);
  });
});

describe("older apps", () => {
  const old = () => merchantAuthRouter.createCaller(as("one"));
  it("still import by address, with the same proof and no server setting", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "x".repeat(40));
    await expect(
      old().simulateShopifyImport({ storeUrl: "ink.example.com" })
    ).rejects.toThrow("Show that this store is yours");
    homepage(await codeFor());
    expect(
      await old().simulateShopifyImport({ storeUrl: "ink.example.com" })
    ).toMatchObject({ queued: true });
    expect(await old().getSyncStatus()).toMatchObject({ status: "syncing" });
    vi.unstubAllEnvs();
  });
});
