/**
 * For tests only: the real queries, run on an in-memory SQLite database. It covers the plain MySQL the
 * catalogue and store order code uses. Row locks are dropped, so it says nothing about two servers at once.
 */
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { getTableConfig, type MySqlTable } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql-proxy";
import * as schema from "../../drizzle/schema";
import type { NotifyDb } from "./notify";

// vite drops "node:" from an import and then cannot find it
const sqliteModule = createRequire(import.meta.url)(
  "node:sqlite"
) as typeof import("node:sqlite");

const TABLES: MySqlTable[] = [
  schema.merchants,
  schema.products,
  schema.productVariants,
  schema.stockAdjustments,
  schema.suppliers,
  schema.notificationOutbox,
  schema.userBlocks,
  schema.users,
  schema.orders,
  schema.orderItems,
  schema.paymentLedger,
  schema.artistSettings,
  schema.stripeWebhookEvents,
];

function create(table: MySqlTable): string {
  const { name, columns } = getTableConfig(table);
  return `create table \`${name}\` (${columns
    .map(column => {
      const type = /int/.test(column.getSQLType()) ? "integer" : "text";
      if (column.primary) return `\`${column.name}\` ${type} primary key`;
      const value = column.default;
      const fallback =
        value === undefined
          ? ""
          : typeof value === "object"
            ? " default (datetime('now'))"
            : ` default ${typeof value === "string" ? `'${value}'` : value}`;
      return `\`${column.name}\` ${type}${column.notNull ? " not null" : ""}${fallback}`;
    })
    .join(", ")})`;
}

/** SQLite has no DEFAULT in a list of values, so each row is inserted with only what it has. */
function insert(sqlite: DatabaseSync, sql: string, params: any[]) {
  // the one "on duplicate key" used here changes nothing: it only leaves the first row alone
  const [plain, repeat] = sql.split(" on duplicate key update ");
  const [, table, names, list] =
    /^insert into `(\w+)` \(([^)]*)\) values (.*)$/s.exec(plain)!;
  const columns = names.split(", ");
  let first = 0;
  for (const row of list.slice(1, -1).split("), (")) {
    const values = row.split(", ");
    const kept = columns.filter((_, i) => values[i] !== "default");
    const own = params.splice(0, kept.length);
    const { lastInsertRowid } = sqlite
      .prepare(
        `insert ${repeat ? "or ignore " : ""}into \`${table}\` (${kept.join(", ")}) values (${kept.map(() => "?").join(", ")})`
      )
      .run(...own);
    first ||= Number(lastInsertRowid);
  }
  return { rows: [{ insertId: first, affectedRows: 1 }] };
}

export function catalogueTestDb() {
  const sqlite = new sqliteModule.DatabaseSync(":memory:");
  for (const table of TABLES) sqlite.exec(create(table));
  sqlite.exec(
    "create unique index one_source on products (artistId, externalId); create unique index one_option on productVariants (productId, externalId)"
  );
  sqlite.function("JSON_UNQUOTE", value => value);
  sqlite.function("SUBSTRING_INDEX", (text, mark, _count) =>
    text === null ? null : String(text).split(String(mark)).pop()!
  );
  const db = drizzle(
    async (query, params, method) => {
      const values = params.map(value =>
        value instanceof Date ? value.toISOString() : value
      );
      if (query.startsWith("insert")) return insert(sqlite, query, values);
      const statement = sqlite.prepare(
        query
          .replace(/ for update( skip locked)?/g, "")
          .replace(/NOW\(\) - INTERVAL 1 DAY/g, "datetime('now', '-1 day')")
          .replace(
            /TIMESTAMPDIFF\(SECOND, (\S+), NOW\(\)\)/g,
            "CAST((julianday('now') - julianday($1)) * 86400 AS INTEGER)"
          )
      );
      if (method !== "all") {
        statement.run(...(values as any[]));
        return { rows: [{ insertId: 0, affectedRows: 1 }] };
      }
      statement.setReturnArrays(true);
      return { rows: statement.all(...(values as any[])) as any[] };
    },
    { schema }
  ) as unknown as NotifyDb;
  let depth = 0;
  /** Stands in for withDatabaseTransaction. */
  const transaction = async <T>(work: (tx: NotifyDb) => Promise<T>) => {
    if (depth) return work(db);
    depth++;
    sqlite.exec("begin");
    try {
      const result = await work(db);
      sqlite.exec("commit");
      return result;
    } catch (error) {
      sqlite.exec("rollback");
      throw error;
    } finally {
      depth--;
    }
  };
  return { db, transaction, inTransaction: () => depth > 0 };
}
