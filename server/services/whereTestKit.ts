/* Test kit: reads a drizzle WHERE the way MySQL would, so fake databases in unit tests return only the
   rows the real query would. Supports the conditions router queries are built from: `column = ?`,
   `column <> ?`, `column in (...)`, `column not in (...)`, `column > ?` and `column < ?` (compared as
   strings, which is how MySQL datetimes in "YYYY-MM-DD HH:MM:SS" order), joined by and/or in brackets.
   Anything else is refused, so a test never passes on a condition it did not read. Tests only. */
import { getTableColumns, getTableName, type SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const dialect = new MySqlDialect();

/** The SQL text and parameters of a condition. */
export function renderWhere(condition: SQL | undefined): {
  sql: string;
  params: unknown[];
} {
  if (!condition) return { sql: "", params: [] };
  const { sql, params } = dialect.sqlToQuery(condition);
  return { sql, params };
}

const camel = (name: string) =>
  name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

type Test = (row: Record<string, unknown>) => boolean;

type AnyTable = Parameters<typeof getTableName>[0];

/** Each SQL column name of a table and the key rows are written with ("consent_status" -> "status"). */
const keysOf = (table?: AnyTable) =>
  new Map(
    table
      ? Object.entries(getTableColumns(table as never)).map(
          ([key, column]) => [(column as { name: string }).name, key] as const
        )
      : []
  );

/**
 * The rows the condition keeps. Rows are written with the schema's keys; pass the table so columns
 * named differently in SQL are read right. Throws on anything the kit cannot read, such as OR.
 */
export function keepWhere<T extends Record<string, unknown>>(
  rows: readonly T[],
  condition: SQL | undefined,
  table?: AnyTable
): T[] {
  const { sql, params } = renderWhere(condition);
  if (!sql) return [...rows];
  const test = parseWhere(sql, params, keysOf(table));
  return rows.filter(row => test(row));
}

/* A small reader for what drizzle renders: comparisons joined by and/or, in brackets. */
const COMPARISON =
  /^`(\w+)`(?:\.`(\w+)`)?\s+(=|<>|>|<|in|not in)\s+(\((?:\?(?:, )?)+\)|\?)/;

function parseWhere(
  sql: string,
  params: unknown[],
  keys: Map<string, string>
): Test {
  let at = 0;
  let used = 0;
  const fail = (): never => {
    throw new Error(`whereTestKit cannot read: ${sql}`);
  };
  const skip = () => {
    while (sql[at] === " ") at++;
  };
  const word = (w: string) => {
    skip();
    if (sql.startsWith(`${w} `, at) || sql.startsWith(`${w}(`, at)) {
      at += w.length;
      return true;
    }
    return false;
  };
  const comparison = (): Test => {
    skip();
    const empty = /^(?:`\w+`\.)?`(\w+)` is null/.exec(sql.slice(at));
    if (empty) {
      at += empty[0].length;
      const key = keys.get(empty[1]) ?? camel(empty[1]);
      return row => (key in row ? row[key] : row[empty[1]]) == null;
    }
    const match = COMPARISON.exec(sql.slice(at));
    if (!match) return fail();
    at += match[0].length;
    const column = match[2] ?? match[1];
    const op = match[3];
    const count = (match[4].match(/\?/g) ?? []).length;
    const values = params.slice(used, used + count);
    used += count;
    const key = keys.get(column) ?? camel(column);
    return row => {
      const value = key in row ? row[key] : row[column];
      if (op === "=") return value === values[0];
      if (op === "<>") return value != null && value !== values[0];
      if (op === "in") return values.includes(value);
      if (op === "not in") return value != null && !values.includes(value);
      if (value == null) return false;
      return op === ">"
        ? String(value) > String(values[0])
        : String(value) < String(values[0]);
    };
  };
  const factor = (): Test => {
    skip();
    if (sql[at] === "(") {
      at++;
      const inner = expression();
      skip();
      if (sql[at] !== ")") fail();
      at++;
      return inner;
    }
    return comparison();
  };
  const term = (): Test => {
    const parts = [factor()];
    while (word("and")) parts.push(factor());
    return row => parts.every(part => part(row));
  };
  const expression = (): Test => {
    const parts = [term()];
    while (word("or")) parts.push(term());
    return row => parts.some(part => part(row));
  };
  const test = expression();
  skip();
  if (at !== sql.length || used !== params.length) fail();
  return test;
}

/* ---------------------------------------------------------------- a fake database */
type Row = Record<string, any>;
type Tables = Record<string, Row[]>;

const clone = (tables: Tables): Tables =>
  Object.fromEntries(
    Object.entries(tables).map(([name, rows]) => [
      name,
      rows.map(row => ({ ...row })),
    ])
  );

/** Picks the selected fields, by the column each one names. */
function project(row: Row, table: AnyTable, fields?: Record<string, any>) {
  if (!fields) return { ...row };
  const keys = keysOf(table);
  const out: Row = {};
  for (const [as, column] of Object.entries(fields)) {
    const key = keys.get(String(column?.name)) ?? as;
    out[as] = row[key];
  }
  return out;
}

export interface FakeDatabase {
  /** What has been committed, by SQL table name. */
  tables: Tables;
  /** The handle a router or service is given: select, insert, update, delete, query, transaction. */
  db: any;
  /** Runs work in a transaction: writes land only if it returns, and a row lock waits for the holder. */
  transaction: <T>(work: (tx: any) => Promise<T>) => Promise<T>;
  /** Every SELECT ... FOR UPDATE, by table. */
  locks: string[];
}

/**
 * An in-memory MySQL stand-in for router tests. Rows are kept by SQL table name; WHERE clauses are read
 * by keepWhere. Inside transaction(), the first SELECT ... FOR UPDATE waits until no other transaction
 * holds a lock, then reads what was committed, so tests can race two calls the way MySQL would.
 */
export function fakeDatabase(
  initial: Tables,
  schema: Record<string, unknown>
): FakeDatabase {
  const state = { tables: clone(initial) };
  const locks: string[] = [];
  let lockHolder: object | null = null;
  const waiting: (() => void)[] = [];
  let nextId = 1000;

  const handle = (view: { tables: Tables; owner: object | null }) => {
    const rowsOf = (table: AnyTable) =>
      (view.tables[getTableName(table)] ||= []);
    const select = (fields?: Record<string, any>) => ({
      from: (table: AnyTable) => {
        let condition: SQL | undefined;
        const read = () =>
          keepWhere(rowsOf(table), condition, table).map(r =>
            project(r, table, fields)
          );
        const chain: any = {
          where: (c: SQL | undefined) => {
            condition = c;
            return chain;
          },
          orderBy: () => chain,
          limit: async (n: number) => read().slice(0, n),
          for: async (mode: string) => {
            locks.push(`${getTableName(table)}:${mode}`);
            if (view.owner && mode === "update") {
              while (lockHolder && lockHolder !== view.owner)
                await new Promise<void>(resolve => waiting.push(resolve));
              if (lockHolder !== view.owner) {
                lockHolder = view.owner;
                // read what the transaction that held the lock committed
                view.tables = clone(state.tables);
              }
            }
            return read();
          },
          then: (
            ok: (rows: Row[]) => unknown,
            fail?: (e: unknown) => unknown
          ) => Promise.resolve().then(read).then(ok, fail),
        };
        return chain;
      },
    });
    const write = (table: AnyTable) => {
      let condition: SQL | undefined;
      let values: Row = {};
      const run = (kind: "update" | "delete") => {
        const rows = rowsOf(table);
        const hit = keepWhere(rows, condition, table);
        if (kind === "update")
          for (const row of hit) Object.assign(row, values);
        else
          view.tables[getTableName(table)] = rows.filter(r => !hit.includes(r));
        return [{ affectedRows: hit.length }];
      };
      return {
        run,
        setWhere: (c: SQL | undefined) => (condition = c),
        setValues: (v: Row) => (values = v),
      };
    };
    return {
      select,
      insert: (table: AnyTable) => ({
        values: async (values: Row | Row[]) => {
          const list = Array.isArray(values) ? values : [values];
          let insertId = 0;
          for (const value of list) {
            insertId = value.id ?? nextId++;
            rowsOf(table).push({ id: insertId, ...value });
          }
          return [{ insertId, affectedRows: list.length }];
        },
      }),
      update: (table: AnyTable) => {
        const w = write(table);
        return {
          set: (values: Row) => {
            w.setValues(values);
            return {
              where: async (c: SQL | undefined) => {
                w.setWhere(c);
                return w.run("update");
              },
            };
          },
        };
      },
      delete: (table: AnyTable) => {
        const w = write(table);
        return {
          where: async (c: SQL | undefined) => {
            w.setWhere(c);
            return w.run("delete");
          },
        };
      },
      query: new Proxy(
        {},
        {
          get: (_, key: string) => {
            const table = schema[key] as AnyTable | undefined;
            if (!table) throw new Error(`No table ${key} in the schema`);
            return {
              findMany: async (options?: { where?: SQL; columns?: Row }) =>
                keepWhere(rowsOf(table), options?.where, table).map(r => ({
                  ...r,
                })),
              findFirst: async (options?: { where?: SQL }) => {
                const [row] = keepWhere(rowsOf(table), options?.where, table);
                return row ? { ...row } : undefined;
              },
            };
          },
        }
      ),
    };
  };

  const committed = {
    get tables() {
      return state.tables;
    },
    set tables(t: Tables) {
      state.tables = t;
    },
    owner: null,
  };
  const transaction = async <T>(work: (tx: any) => Promise<T>): Promise<T> => {
    const owner = {};
    const view = { tables: clone(state.tables), owner };
    const tx = handle(view);
    try {
      const result = await work(tx);
      state.tables = view.tables;
      return result;
    } finally {
      if (lockHolder === owner) {
        lockHolder = null;
        waiting.splice(0).forEach(resolve => resolve());
      }
    }
  };
  const db = { ...handle(committed as any), transaction };
  return {
    get tables() {
      return state.tables;
    },
    db,
    transaction,
    locks,
  };
}
