// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Link names end to end against a small in-memory database: the artistSettings rows (publicSlug
 * unique, compared without case as the column's collation does), the retired names in
 * artist_slug_history and the users. Each transaction is all or nothing, and records which tables
 * it locked.
 */
const store = vi.hoisted(() => ({
  settings: [] as Record<string, any>[],
  history: [] as Record<string, any>[],
  users: [] as Record<string, any>[],
  /** The table of every SELECT ... FOR UPDATE, in order. */
  locks: [] as string[],
  /** Runs once before the next write: another request that commits in the same moment. */
  beforeWrite: null as null | (() => void),
  /** False: getDb() has no database. */
  up: true,
  transactions: 0,
  upserts: [] as Record<string, any>[],
  /** Set below, once drizzle can be imported: the database the code under test is given. */
  db: null as unknown,
  transaction: null as null | ((run: (db: unknown) => unknown) => unknown),
}));

vi.mock("../db", () => ({
  getDb: async () => (store.up ? store.db : null),
  getArtistSettings: async (userId: string) =>
    store.settings.find(row => row.userId === userId),
  upsertArtistSettings: async (values: Record<string, any>) => {
    store.upserts.push(values);
    const row = store.settings.find(r => r.userId === values.userId);
    if (row) Object.assign(row, values);
    return row;
  },
}));
vi.mock("../services/core", () => ({
  // the request log has no database here, as in the other router tests
  getDb: async () => null,
  withDatabaseTransaction: (run: (db: unknown) => unknown) =>
    store.transaction!(run),
}));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: async () => "pro",
}));
vi.mock("../services/geocode", () => ({ geocodeAddress: async () => null }));

import { TRPCError } from "@trpc/server";
import type { TrpcContext } from "../_core/context";
import { REQUESTS_PAUSED } from "../../shared/publicOpenings";
import { SLUG_RACE_MESSAGE } from "../../shared/publicSlug";
import { artistSettingsRouter } from "./artistSettings";
import { feedRouter } from "./feed";
import { funnelRouter } from "./funnel";
import { getTableConfig, MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";

const dialect = new MySqlDialect();
const tableName = (table: unknown) =>
  getTableConfig(table as Parameters<typeof getTableConfig>[0]).name;
const rowsOf = (table: unknown): Record<string, any>[] => {
  const name = tableName(table);
  if (name === "artistSettings") return store.settings;
  if (name === "artist_slug_history") return store.history;
  if (name === "users") return store.users;
  return [];
};
const same = (a: unknown, b: unknown) =>
  typeof a === "string" && typeof b === "string"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
/** The rows a WHERE of "column = ?" and "column <> ?" joined by AND picks. */
const matches = (condition: SQL | undefined) => {
  if (!condition) return () => true;
  const { sql, params } = dialect.sqlToQuery(condition);
  const tests = Array.from(
    sql.matchAll(/`\w+`\.`(\w+)` (=|<>) \?/g),
    ([, column, op], i) =>
      (row: Record<string, any>) =>
        op === "="
          ? same(row[column], params[i])
          : !same(row[column], params[i])
  );
  if (!tests.length || /\bor\b/i.test(sql))
    throw new Error(`the fake database cannot read ${sql}`);
  return (row: Record<string, any>) => tests.every(test => test(row));
};
const duplicate = () => {
  const error = new Error(
    "Duplicate entry for key 'artistSettings_publicSlug_unique'"
  );
  // as drizzle wraps what mysql2 throws
  return Object.assign(new Error("Failed query"), {
    cause: Object.assign(error, { code: "ER_DUP_ENTRY", errno: 1062 }),
  });
};
/** What InnoDB throws at the transaction it picks as a deadlock victim, as drizzle wraps it. */
const deadlock = () =>
  Object.assign(new Error("Failed query"), {
    cause: Object.assign(
      new Error(
        "Deadlock found when trying to get lock; try restarting transaction"
      ),
      { code: "ER_LOCK_DEADLOCK", errno: 1213 }
    ),
  });
/** The unique keys: a link name is held by one artist (any case), a retired name once. */
function checkUnique() {
  const slugs = store.settings
    .map(r => r.publicSlug?.toLowerCase())
    .filter(Boolean);
  const retired = store.history.map(r => r.slug.toLowerCase());
  if (
    new Set(slugs).size !== slugs.length ||
    new Set(retired).size !== retired.length
  )
    throw duplicate();
}
function written() {
  const hook = store.beforeWrite;
  store.beforeWrite = null;
  hook?.();
}
const query = (table: unknown, condition?: SQL) => {
  const run = () =>
    rowsOf(table)
      .filter(matches(condition))
      .map(r => ({ ...r }));
  const q: any = {
    limit: () => q,
    orderBy: () => q,
    for: async () => {
      store.locks.push(tableName(table));
      return run();
    },
    then: (ok: any, fail: any) => Promise.resolve().then(run).then(ok, fail),
  };
  return q;
};
const fakeDb = {
  select: () => ({
    from: (table: unknown) => ({
      where: (condition: SQL) => query(table, condition),
    }),
  }),
  query: Object.fromEntries(
    ["artistSettings", "users", "leads"].map(name => [
      name,
      {
        findFirst: async ({ where }: { where?: SQL } = {}) =>
          name === "leads"
            ? undefined
            : (
                await query(
                  name === "users"
                    ? (await import("../../drizzle/schema")).users
                    : (await import("../../drizzle/schema")).artistSettings,
                  where
                )
              )[0],
      },
    ])
  ),
  insert: (table: unknown) => ({
    values: (value: Record<string, any>) => {
      const add = (onDuplicate?: Record<string, any>) => {
        written();
        const rows = rowsOf(table);
        if (tableName(table) === "artist_slug_history") {
          const held = rows.find(r => same(r.slug, value.slug));
          if (held && onDuplicate) return Object.assign(held, onDuplicate);
        }
        rows.push(
          tableName(table) === "artistSettings"
            ? { id: rows.length + 1, ...value }
            : { ...value }
        );
        checkUnique();
      };
      return {
        onDuplicateKeyUpdate: async ({ set }: { set: Record<string, any> }) =>
          add(set),
        then: (ok: any, fail: any) =>
          Promise.resolve()
            .then(() => add())
            .then(ok, fail),
      };
    },
  }),
  update: (table: unknown) => ({
    set: (value: Record<string, any>) => ({
      where: async (condition: SQL) => {
        written();
        for (const r of rowsOf(table).filter(matches(condition)))
          Object.assign(r, value);
        checkUnique();
      },
    }),
  }),
  delete: (table: unknown) => ({
    where: async (condition: SQL) => {
      written();
      const rows = rowsOf(table);
      const keep = rows.filter(r => !matches(condition)(r));
      rows.splice(0, rows.length, ...keep);
    },
  }),
};
let depth = 0;
store.db = fakeDb;
/** All or nothing: a failure puts every row back as it was. A nested call joins the open one. */
store.transaction = async run => {
  if (depth) return run(fakeDb);
  store.transactions++;
  const before = {
    settings: store.settings.map(r => ({ ...r })),
    history: store.history.map(r => ({ ...r })),
  };
  depth++;
  try {
    return await run(fakeDb);
  } catch (error) {
    store.settings.splice(0, store.settings.length, ...before.settings);
    store.history.splice(0, store.history.length, ...before.history);
    throw error;
  } finally {
    depth--;
  }
};

const ctx = (user: { id: string; role: string } | null) =>
  ({ user, req: {}, res: {} }) as unknown as TrpcContext;
const funnel = (id: string | null, role = "artist") =>
  funnelRouter.createCaller(ctx(id ? { id, role } : null));
const settingsOf = (id: string) =>
  artistSettingsRouter.createCaller(ctx({ id, role: "artist" }));

const row = (userId: string, publicSlug: string | null, extra = {}) => ({
  id: store.settings.length + 1,
  userId,
  publicSlug,
  funnelEnabled: 1,
  workSchedule: "{}",
  services: "[]",
  timeZone: "Australia/Brisbane",
  ...extra,
});
const slugOf = (userId: string) =>
  store.settings.find(r => r.userId === userId)?.publicSlug;
const historyOf = (userId: string) =>
  store.history
    .filter(r => r.userId === userId)
    .map(r => r.slug)
    .sort();

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as TRPCError;
  }
  throw new Error("expected a refusal");
}

beforeEach(() => {
  store.users = [
    { id: "mika", role: "artist", name: "Mika" },
    { id: "rory", role: "artist", name: "Rory" },
    { id: "new", role: "artist", name: "New" },
  ];
  store.settings = [];
  store.settings.push(row("mika", "mika-ink"));
  store.settings.push(row("rory", "rory"));
  store.history = [];
  store.locks = [];
  store.beforeWrite = null;
  store.up = true;
  store.transactions = 0;
  store.upserts = [];
});

describe("funnel.checkSlugAvailability", () => {
  it("reads the caller's own name as theirs, in any case", async () => {
    expect(
      await funnel("mika").checkSlugAvailability({ slug: "Mika-Ink" })
    ).toEqual({ available: true, reason: "own" });
    // anyone else, signed in or not, is told it is taken
    expect(
      await funnel("rory").checkSlugAvailability({ slug: "mika-ink" })
    ).toEqual({ available: false, reason: "taken" });
    expect(
      await funnel(null).checkSlugAvailability({ slug: "mika-ink" })
    ).toEqual({ available: false, reason: "taken" });
  });

  it("says why a name cannot be taken: format, reserved, or free", async () => {
    const check = (slug: string) =>
      funnel("mika").checkSlugAvailability({ slug });
    expect(await check("mika--ink")).toEqual({
      available: false,
      reason: "format",
    });
    expect(await check("-mika")).toEqual({
      available: false,
      reason: "format",
    });
    expect(await check("settings")).toEqual({
      available: false,
      reason: "reserved",
    });
    expect(await check("mika-tattoo")).toEqual({ available: true });
  });

  it("keeps a legacy name the caller already has as theirs, whatever today's rules say", async () => {
    store.settings[0].publicSlug = "settings";
    expect(
      await funnel("mika").checkSlugAvailability({ slug: "settings" })
    ).toEqual({ available: true, reason: "own" });
  });

  it("throws when there is no database, instead of saying taken", async () => {
    store.up = false;
    const error = await refusal(
      funnel("mika").checkSlugAvailability({ slug: "mika-tattoo" })
    );
    expect(error.code).toBe("INTERNAL_SERVER_ERROR");
  });

  it("reads another artist's retired name as taken, and the caller's own as free", async () => {
    store.history.push({ slug: "old-mika", userId: "mika" });
    expect(
      await funnel("rory").checkSlugAvailability({ slug: "old-mika" })
    ).toEqual({ available: false, reason: "taken" });
    expect(
      await funnel("mika").checkSlugAvailability({ slug: "old-mika" })
    ).toEqual({ available: true });
  });
});

describe("funnel.updateFunnelSettings: changing the link name", () => {
  it("changes it under the artist's row lock and keeps the old name for them", async () => {
    await funnel("mika").updateFunnelSettings({ publicSlug: "Mika-Tattoo" });
    expect(slugOf("mika")).toBe("mika-tattoo");
    expect(historyOf("mika")).toEqual(["mika-ink"]);
    expect(store.locks[0]).toBe("artistSettings");
    expect(store.transactions).toBe(1);
  });

  it("does nothing new on a retry, or when the name is the same in another case", async () => {
    await funnel("mika").updateFunnelSettings({ publicSlug: "mika-tattoo" });
    await funnel("mika").updateFunnelSettings({ publicSlug: "mika-tattoo" });
    await funnel("mika").updateFunnelSettings({ publicSlug: "MIKA-TATTOO" });
    expect(slugOf("mika")).toBe("mika-tattoo");
    expect(historyOf("mika")).toEqual(["mika-ink"]);
  });

  it("refuses a reserved or badly shaped name only when it changes", async () => {
    const reserved = await refusal(
      funnel("mika").updateFunnelSettings({ publicSlug: "settings" })
    );
    expect(reserved.code).toBe("BAD_REQUEST");
    const shape = await refusal(
      funnel("mika").updateFunnelSettings({ publicSlug: "mika--ink" })
    );
    expect(shape.code).toBe("BAD_REQUEST");
    expect(slugOf("mika")).toBe("mika-ink");
    expect(store.history).toEqual([]);
    // a name saved before the rules stays, and other changes still save
    store.settings[0].publicSlug = "settings";
    await funnel("mika").updateFunnelSettings({
      publicSlug: "settings",
      funnelEnabled: false,
    });
    expect(slugOf("mika")).toBe("settings");
    expect(store.settings[0].funnelEnabled).toBe(false);
  });

  it("refuses another artist's current name with a calm CONFLICT", async () => {
    const error = await refusal(
      funnel("rory").updateFunnelSettings({ publicSlug: "MIKA-INK" })
    );
    expect(error.code).toBe("CONFLICT");
    expect(error.message).toBe(
      "Someone already has that link name. Try another."
    );
    expect(slugOf("rory")).toBe("rory");
  });

  it("will not give another artist a name someone moved away from", async () => {
    await funnel("mika").updateFunnelSettings({ publicSlug: "mika-tattoo" });
    const error = await refusal(
      funnel("rory").updateFunnelSettings({ publicSlug: "mika-ink" })
    );
    expect(error.code).toBe("CONFLICT");
    expect(slugOf("rory")).toBe("rory");
    expect(store.history).toEqual([
      expect.objectContaining({ slug: "mika-ink", userId: "mika" }),
    ]);
  });

  it("lets an artist take back their own old name, which is then current, not retired", async () => {
    await funnel("mika").updateFunnelSettings({ publicSlug: "mika-tattoo" });
    await funnel("mika").updateFunnelSettings({ publicSlug: "mika-ink" });
    expect(slugOf("mika")).toBe("mika-ink");
    expect(historyOf("mika")).toEqual(["mika-tattoo"]);
  });

  it("turns a duplicate-key race into CONFLICT and leaves nothing half-done", async () => {
    // another artist takes the name between this artist's check and their write
    store.beforeWrite = () => {
      store.settings.find(r => r.userId === "rory")!.publicSlug = "fresh-ink";
    };
    const error = await refusal(
      funnel("mika").updateFunnelSettings({ publicSlug: "fresh-ink" })
    );
    expect(error.code).toBe("CONFLICT");
    expect(error.message).toBe(SLUG_RACE_MESSAGE);
    expect(slugOf("mika")).toBe("mika-ink");
    expect(store.history).toEqual([]);
  });

  it("never locks the retired names it reads, so two renames at once cannot deadlock on them", async () => {
    await funnel("mika").updateFunnelSettings({ publicSlug: "mika-tattoo" });
    await funnel("rory").updateFunnelSettings({ publicSlug: "rory-ink" });
    expect(store.locks).not.toContain("artist_slug_history");
    expect(historyOf("mika")).toEqual(["mika-ink"]);
    expect(historyOf("rory")).toEqual(["rory"]);
  });

  it("runs the whole save again once when it is picked as a deadlock victim", async () => {
    store.beforeWrite = () => {
      throw deadlock();
    };
    await funnel("mika").updateFunnelSettings({
      publicSlug: "mika-tattoo",
      funnelEnabled: false,
    });
    expect(store.transactions).toBe(2);
    expect(slugOf("mika")).toBe("mika-tattoo");
    expect(historyOf("mika")).toEqual(["mika-ink"]);
    expect(store.settings[0].funnelEnabled).toBe(false);
  });

  it("refuses calmly after a second deadlock, with nothing half-done", async () => {
    const again = () => {
      store.beforeWrite = again;
      throw deadlock();
    };
    store.beforeWrite = again;
    const error = await refusal(
      funnel("mika").updateFunnelSettings({ publicSlug: "mika-tattoo" })
    );
    store.beforeWrite = null;
    expect(error.code).toBe("CONFLICT");
    expect(error.message).toBe(SLUG_RACE_MESSAGE);
    expect(store.transactions).toBe(2);
    expect(slugOf("mika")).toBe("mika-ink");
    expect(store.history).toEqual([]);
  });

  it("gives an artist with no settings yet a row holding the name", async () => {
    await funnel("new").updateFunnelSettings({
      publicSlug: "new-artist",
      funnelEnabled: true,
    });
    expect(store.locks.slice(0, 2)).toEqual(["artistSettings", "users"]);
    expect(store.settings.find(r => r.userId === "new")).toMatchObject({
      publicSlug: "new-artist",
      workSchedule: "{}",
      services: "[]",
      funnelEnabled: true,
    });
  });
});

describe("artistSettings.upsert: the link name goes through the same checks", () => {
  it("claims a new name and never writes it itself", async () => {
    await settingsOf("mika").upsert({
      publicSlug: "Mika-Tattoo",
      businessName: "Mika Ink",
    });
    expect(slugOf("mika")).toBe("mika-tattoo");
    expect(historyOf("mika")).toEqual(["mika-ink"]);
    expect(store.upserts).toHaveLength(1);
    expect(store.upserts[0]).not.toHaveProperty("publicSlug");
    expect(store.upserts[0].businessName).toBe("Mika Ink");
  });

  it("refuses a taken, reserved or misshapen name, and saves nothing", async () => {
    for (const [slug, code] of [
      ["rory", "CONFLICT"],
      ["api", "BAD_REQUEST"],
      ["a--b", "BAD_REQUEST"],
    ] as const) {
      const error = await refusal(
        settingsOf("mika").upsert({ publicSlug: slug, businessName: "X" })
      );
      expect(error.code, slug).toBe(code);
    }
    expect(slugOf("mika")).toBe("mika-ink");
    expect(store.upserts).toEqual([]);
  });

  it("claims the name again once after a deadlock", async () => {
    store.beforeWrite = () => {
      throw deadlock();
    };
    await settingsOf("mika").upsert({
      publicSlug: "mika-tattoo",
      businessName: "Mika Ink",
    });
    expect(store.transactions).toBe(2);
    expect(slugOf("mika")).toBe("mika-tattoo");
    expect(historyOf("mika")).toEqual(["mika-ink"]);
    expect(store.upserts).toHaveLength(1);
  });

  it("changes nothing for the same name or a blank one", async () => {
    await settingsOf("mika").upsert({ publicSlug: "MIKA-INK" });
    await settingsOf("mika").upsert({ publicSlug: " " });
    expect(slugOf("mika")).toBe("mika-ink");
    expect(store.history).toEqual([]);
  });
});

describe("old links", () => {
  beforeEach(async () => {
    await funnel("mika").updateFunnelSettings({ publicSlug: "mika-tattoo" });
  });

  it("open the artist's page and say where it is now", async () => {
    const page = await feedRouter
      .createCaller(ctx(null))
      .getPublicArtistProfile({ slug: "Mika-Ink" });
    expect(page).toMatchObject({
      id: "mika",
      slug: "mika-tattoo",
      movedTo: "mika-tattoo",
    });
    const now = await feedRouter
      .createCaller(ctx(null))
      .getPublicArtistProfile({ slug: "mika-tattoo" });
    expect(now).not.toHaveProperty("movedTo");
  });

  it("send a request to the artist the name belonged to, paused page and all", async () => {
    store.settings.find(r => r.userId === "mika")!.funnelEnabled = 0;
    const request = {
      artistSlug: "mika-ink",
      firstName: "Ada",
      lastName: "Lee",
      phone: "0400000000",
      email: "ada@example.com",
      birthdate: "1990-01-01",
      acceptedTerms: true,
      description: "A small fern on my wrist",
      styles: ["Fine line"],
    };
    // reached the artist: their paused page refuses it, as it would at the current link
    const paused = await refusal(funnel(null).submitPublicBooking(request));
    expect(paused.code).toBe("CONFLICT");
    expect(paused.message).toBe(REQUESTS_PAUSED);
    expect(store.locks).toContain("users");
    // a name nobody ever had is still not found
    const unknown = await refusal(
      funnel(null).submitPublicBooking({ ...request, artistSlug: "nobody" })
    );
    expect(unknown.code).toBe("NOT_FOUND");
  });

  it("stop when the artist's page has no link any more", async () => {
    store.settings.find(r => r.userId === "mika")!.publicSlug = null;
    const error = await refusal(
      feedRouter
        .createCaller(ctx(null))
        .getPublicArtistProfile({ slug: "mika-ink" })
    );
    expect(error.code).toBe("NOT_FOUND");
  });
});
