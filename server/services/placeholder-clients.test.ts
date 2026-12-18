// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const m = vi.hoisted(() => ({ db: null as any }));
vi.mock("./core", () => ({
  getDb: async () => m.db,
  withDatabaseTransaction: async (work: (db: any) => unknown) => work(m.db),
}));
vi.mock("./offerAvailability", () => ({ offersEnabled: () => false }));

import {
  CLIENT_HOLDER_TABLES,
  deleteAllClientsForArtist,
  removeUnusedPlaceholderClients,
} from "./appointmentService";

const dialect = new MySqlDialect();
type Write = { table: string; sql: string; params: unknown[] };

/**
 * A database that answers every select on a table with that table's rows (users only when the
 * placeholder query's conditions would keep them), and records every delete and every holder read.
 */
function fakeDb(rows: Record<string, any[]>) {
  const deleted: Write[] = [];
  const read: Write[] = [];
  const select = () => ({
    from: (table: any) => ({
      where: async (condition: any) => {
        const name = getTableName(table);
        read.push({ table: name, ...dialect.sqlToQuery(condition) });
        return rows[name] ?? [];
      },
    }),
  });
  m.db = {
    select,
    selectDistinct: select,
    delete: (table: any) => ({
      where: async (condition: any) => {
        deleted.push({
          table: getTableName(table),
          ...dialect.sqlToQuery(condition),
        });
      },
    }),
    query: { clientOffers: { findFirst: async () => undefined } },
  };
  return { deleted, read };
}

beforeEach(() => {
  m.db = null;
});

describe("CLIENT_HOLDER_TABLES", () => {
  it("lists every record that keeps a client, and not the artist's own link to them", () => {
    expect(CLIENT_HOLDER_TABLES.map(t => getTableName(t)).sort()).toEqual(
      [
        "appointments",
        "leads",
        "consultations",
        "sessionPlans",
        "consent_forms",
        "payment_ledger",
        "payment_requests",
        "client_content",
        "waitlist_entries",
        "issued_vouchers",
        "issued_promotions",
        "client_offers",
        "orders",
        "procedure_logs",
      ].sort()
    );
  });
});

describe("removeUnusedPlaceholderClients", () => {
  it("keeps a placeholder another artist has tagged", async () => {
    const { deleted, read } = fakeDb({
      users: [{ id: "client_1" }],
      client_tags: [{ clientId: "client_1" }],
    });
    expect(await removeUnusedPlaceholderClients(m.db, ["client_1"])).toBe(0);
    expect(deleted).toHaveLength(0);
    expect(read.map(r => r.table)).toContain("client_tags");
  });

  it("checks every holder, then deletes only a never-signed-in client record", async () => {
    const { deleted, read } = fakeDb({ users: [{ id: "client_1" }] });
    expect(await removeUnusedPlaceholderClients(m.db, ["client_1"])).toBe(1);
    const checked = new Set(read.map(r => r.table));
    for (const table of CLIENT_HOLDER_TABLES)
      expect(checked.has(getTableName(table)), getTableName(table)).toBe(true);
    for (const name of ["conversations", "client_notes", "client_tags"])
      expect(checked.has(name), name).toBe(true);
    expect(deleted).toHaveLength(1);
    expect(deleted[0].table).toBe("users");
    expect(deleted[0].sql).toMatch(/`password` is null/);
    expect(deleted[0].sql).toMatch(/`clerkId` is null/);
    expect(deleted[0].sql).toMatch(/`googleSub` is null/);
    expect(deleted[0].params).toContain("client_1");
  });

  it("never touches an id that is not artist-made", async () => {
    const { deleted, read } = fakeDb({ users: [{ id: "user_real" }] });
    expect(await removeUnusedPlaceholderClients(m.db, ["user_real"])).toBe(0);
    expect(read).toHaveLength(0);
    expect(deleted).toHaveLength(0);
  });
});

describe("deleteAllClientsForArtist and tags", () => {
  it("removes the artist's tags on each client it removes, and only those", async () => {
    const { deleted } = fakeDb({
      conversations: [
        { id: 10, clientId: "user_real" },
        { id: 11, clientId: "client_1" },
      ],
    });
    await deleteAllClientsForArtist("artist");
    const tags = deleted.filter(d => d.table === "client_tags");
    expect(tags).toHaveLength(1);
    expect(tags[0].sql).toMatch(/`artist_id` = \?/);
    expect(tags[0].params).toEqual(["artist", "user_real", "client_1"]);
  });
});
