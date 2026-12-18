/* An in-memory stand-in for the drizzle MySQL handle, for unit tests only.

   It runs the plain drizzle calls the server makes (select/from/where/orderBy/limit/for, innerJoin and
   leftJoin on simple conditions, insert/values, update/set/where, query.<table>.findFirst/findMany,
   transaction) against JavaScript rows, evaluating the condition helpers (and, or, not, eq, ne, lt,
   lte, gt, gte, isNull, isNotNull, inArray, notInArray). Raw SQL fragments are refused loudly, so a test
   never passes by silently ignoring a condition: mock the function that writes them instead.

   Row locks are recorded (`locks`) so tests can check lock order; they never block. */
import {
  Column,
  getTableName,
  is,
  Param,
  SQL,
  StringChunk,
  Table,
} from "drizzle-orm";
import * as schema from "../../../drizzle/schema";

type Row = Record<string, any>;
type Scope = Record<string, Row | null>;

type Token =
  | { t: "op"; v: string }
  | { t: "col"; table: string; name: string }
  | { t: "val"; v: unknown }
  | { t: "list"; v: unknown[] };

const KEYWORDS =
  /\s*(\(|\)|<>|<=|>=|=|<|>|not in\b|in\b|is not null\b|is null\b|and\b|or\b|not\b|true\b|false\b|asc\b|desc\b|,)\s*/iy;

function tokens(chunk: unknown, out: Token[] = []): Token[] {
  if (chunk === undefined) return out;
  if (is(chunk, SQL)) {
    for (const part of (chunk as SQL).queryChunks) tokens(part, out);
    return out;
  }
  if (is(chunk, StringChunk)) {
    const text = (chunk as StringChunk).value.join("");
    let at = 0;
    while (at < text.length) {
      if (/\s/.test(text[at])) {
        at++;
        continue;
      }
      KEYWORDS.lastIndex = at;
      const m = KEYWORDS.exec(text);
      if (!m)
        throw new Error(
          `memoryDb cannot run this SQL: ${JSON.stringify(text.slice(at))}`
        );
      out.push({ t: "op", v: m[1].toLowerCase() });
      at = KEYWORDS.lastIndex;
    }
    return out;
  }
  if (is(chunk, Column)) {
    const column = chunk as Column;
    out.push({
      t: "col",
      table: getTableName(column.table),
      name: keyOf(column),
    });
    return out;
  }
  if (is(chunk, Param)) {
    out.push({ t: "val", v: (chunk as Param).value });
    return out;
  }
  if (Array.isArray(chunk)) {
    out.push({
      t: "list",
      v: chunk.map(item => (is(item, Param) ? (item as Param).value : item)),
    });
    return out;
  }
  if (is(chunk, Table))
    throw new Error("memoryDb cannot run a table inside a condition");
  // a plain value bound by sql``
  out.push({ t: "val", v: chunk });
  return out;
}

/** Rows are kept by their schema keys (transactionType), as drizzle returns them, not column names. */
const COLUMN_KEYS = new WeakMap<object, string>();
const keyOf = (column: Column) => COLUMN_KEYS.get(column) ?? column.name;

const cmp = (a: any, b: any) => {
  if (typeof a === "number" || typeof b === "number")
    return Number(a) - Number(b);
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
};

/** Evaluates a condition for one scope (table name -> row). */
export function evaluate(condition: unknown, scope: Scope): boolean {
  if (condition === undefined) return true;
  const list = tokens(condition);
  let i = 0;
  const peek = () => list[i];
  const isOp = (v: string) => {
    const tok = list[i];
    return tok?.t === "op" && tok.v === v;
  };
  const value = (tok: Token): any => {
    if (tok.t === "col") {
      const row = scope[tok.table];
      return row ? (row[tok.name] ?? null) : null;
    }
    if (tok.t === "val") return tok.v;
    if (tok.t === "list") return tok.v;
    throw new Error(`memoryDb expected a value, found ${tok.v}`);
  };
  const orExpr = (): boolean => {
    let result = andExpr();
    while (isOp("or")) {
      i++;
      const right = andExpr();
      result = result || right;
    }
    return result;
  };
  const andExpr = (): boolean => {
    let result = unary();
    while (isOp("and")) {
      i++;
      const right = unary();
      result = result && right;
    }
    return result;
  };
  const unary = (): boolean => {
    if (isOp("not")) {
      i++;
      return !unary();
    }
    return primary();
  };
  const primary = (): boolean => {
    if (isOp("(")) {
      i++;
      const inner = orExpr();
      if (!isOp(")")) throw new Error("memoryDb: unbalanced condition");
      i++;
      return inner;
    }
    if (isOp("true")) {
      i++;
      return true;
    }
    if (isOp("false")) {
      i++;
      return false;
    }
    const left = value(list[i++]);
    const op = peek();
    if (!op || op.t !== "op" || [")", "and", "or"].includes(op.v))
      return !!left;
    i++;
    switch (op.v) {
      case "is null":
        return left === null || left === undefined;
      case "is not null":
        return left !== null && left !== undefined;
      case "in":
      case "not in": {
        const values = value(list[i++]) as unknown[];
        const found =
          left !== null && values.some(v => cmp(v, left) === 0 && v !== null);
        return op.v === "in" ? found : left !== null && !found;
      }
    }
    const right = value(list[i++]);
    if (
      left === null ||
      left === undefined ||
      right === null ||
      right === undefined
    )
      return false;
    const c = cmp(left, right);
    switch (op.v) {
      case "=":
        return c === 0;
      case "<>":
        return c !== 0;
      case "<":
        return c < 0;
      case "<=":
        return c <= 0;
      case ">":
        return c > 0;
      case ">=":
        return c >= 0;
    }
    throw new Error(`memoryDb: unknown operator ${op.v}`);
  };
  const result = orExpr();
  if (i !== list.length)
    throw new Error("memoryDb: condition was not read to its end");
  return result;
}

/** Table name -> schema key (for db.query.<key>). */
const TABLES = new Map<string, any>();
for (const value of Object.values(schema))
  if (is(value, Table)) TABLES.set(getTableName(value as Table), value);
const KEY_OF = new Map<any, string>();
for (const [key, value] of Object.entries(schema))
  if (is(value, Table)) {
    KEY_OF.set(value, key);
    for (const [field, column] of Object.entries(value as object))
      if (is(column, Column)) COLUMN_KEYS.set(column, field);
  }

function columnsOf(table: any): Record<string, Column> {
  const out: Record<string, Column> = {};
  for (const [key, value] of Object.entries(table))
    if (is(value, Column)) out[key] = value as Column;
  return out;
}

function sortRows(rows: Scope[], orders: unknown[]) {
  if (!orders.length) return rows;
  const keys = orders.map(order => {
    const list = tokens(order);
    const col = list.find(t => t.t === "col") as Extract<Token, { t: "col" }>;
    const desc = list.some(t => t.t === "op" && t.v === "desc");
    if (!col) throw new Error("memoryDb: unsupported order");
    return { col, desc };
  });
  return [...rows].sort((a, b) => {
    for (const { col, desc } of keys) {
      const c = cmp(
        a[col.table]?.[col.name] ?? "",
        b[col.table]?.[col.name] ?? ""
      );
      if (c) return desc ? -c : c;
    }
    return 0;
  });
}

export interface MemoryDb {
  tables: Record<string, Row[]>;
  locks: string[];
  /** Every insert, update in order, by table name. */
  log: { op: "insert" | "update"; table: string; values: Row }[];
  db: any;
}

/** A fresh database; `seed` rows by table name ("sessionPlans", "waitlist_entries", ...). */
export function memoryDb(seed: Record<string, Row[]> = {}): MemoryDb {
  const state: MemoryDb = { tables: {}, locks: [], log: [], db: null };
  const rowsOf = (table: any) => {
    const name = getTableName(table);
    return (state.tables[name] ??= []);
  };
  for (const [name, rows] of Object.entries(seed)) {
    if (!TABLES.has(name)) throw new Error(`memoryDb: no table ${name}`);
    state.tables[name] = rows.map(r => ({ ...r }));
  }

  const select = (fields?: Record<string, unknown>) => {
    let base: any;
    const joins: { table: any; on: unknown; left: boolean }[] = [];
    let where: unknown;
    let orders: unknown[] = [];
    let limit = Infinity;
    let lock: string | null = null;
    const run = () => {
      const baseName = getTableName(base);
      let scopes: Scope[] = rowsOf(base).map(row => ({ [baseName]: row }));
      for (const join of joins) {
        const name = getTableName(join.table);
        const next: Scope[] = [];
        for (const scope of scopes) {
          const hits = rowsOf(join.table).filter(row =>
            evaluate(join.on, { ...scope, [name]: row })
          );
          if (hits.length)
            for (const hit of hits) next.push({ ...scope, [name]: hit });
          else if (join.left) next.push({ ...scope, [name]: null });
        }
        scopes = next;
      }
      scopes = scopes.filter(scope => evaluate(where, scope));
      scopes = sortRows(scopes, orders).slice(0, limit);
      if (lock)
        for (const scope of scopes)
          state.locks.push(`${baseName}:${scope[baseName]!.id}:${lock}`);
      return scopes.map(scope => {
        if (!fields) {
          if (joins.length) return Object.fromEntries(Object.entries(scope));
          return { ...scope[baseName] };
        }
        const out: Row = {};
        for (const [key, field] of Object.entries(fields)) {
          if (is(field, Column)) {
            const c = field as Column;
            out[key] = scope[getTableName(c.table)]?.[keyOf(c)] ?? null;
          } else throw new Error(`memoryDb cannot select ${key}`);
        }
        return out;
      });
    };
    const builder: any = {
      from(table: any) {
        base = table;
        return builder;
      },
      innerJoin(table: any, on: unknown) {
        joins.push({ table, on, left: false });
        return builder;
      },
      leftJoin(table: any, on: unknown) {
        joins.push({ table, on, left: true });
        return builder;
      },
      where(condition: unknown) {
        where = condition;
        return builder;
      },
      orderBy(...o: unknown[]) {
        orders = o;
        return builder;
      },
      limit(n: number) {
        limit = n;
        return builder;
      },
      for(mode: string, options?: { skipLocked?: boolean }) {
        lock = options?.skipLocked ? `${mode}-skip` : mode;
        return builder;
      },
      then(resolve: (rows: Row[]) => unknown, reject: (e: unknown) => unknown) {
        try {
          return Promise.resolve(run()).then(resolve, reject);
        } catch (error) {
          return Promise.reject(error).then(resolve, reject);
        }
      },
    };
    return builder;
  };

  const insert = (table: any) => ({
    values(values: Row | Row[]) {
      const list = Array.isArray(values) ? values : [values];
      const rows = rowsOf(table);
      const cols = columnsOf(table);
      let insertId = 0;
      for (const value of list) {
        const row: Row = {};
        for (const [key, col] of Object.entries(cols)) {
          if (value[key] !== undefined) row[key] = value[key];
          else if (col.default !== undefined && !is(col.default, SQL))
            row[key] = col.default;
          else row[key] = null;
        }
        // a key that exists already is left as it is (the on-duplicate-key no-op the server uses)
        if (
          row.id !== null &&
          row.id !== undefined &&
          rows.some(r => r.id === row.id)
        ) {
          insertId = row.id;
          continue;
        }
        if (row.id === null || row.id === undefined)
          row.id =
            rows.reduce((max, r) => Math.max(max, Number(r.id) || 0), 0) + 1;
        insertId = row.id;
        rows.push(row);
        state.log.push({
          op: "insert",
          table: getTableName(table),
          values: row,
        });
      }
      const result = Promise.resolve([{ insertId, affectedRows: list.length }]);
      return Object.assign(result, {
        onDuplicateKeyUpdate: () => result,
      });
    },
  });

  const update = (table: any) => ({
    set(values: Row) {
      return {
        async where(condition: unknown) {
          const name = getTableName(table);
          let affectedRows = 0;
          for (const row of rowsOf(table)) {
            if (!evaluate(condition, { [name]: row })) continue;
            for (const [key, value] of Object.entries(values)) {
              if (is(value, SQL))
                row[key] = new Date()
                  .toISOString()
                  .slice(0, 19)
                  .replace("T", " ");
              else row[key] = value;
            }
            affectedRows++;
            state.log.push({
              op: "update",
              table: name,
              values: { id: row.id, ...values },
            });
          }
          return [{ affectedRows }];
        },
      };
    },
  });

  const query = new Proxy(
    {},
    {
      get(_target, key: string) {
        const table = (schema as any)[key];
        if (!table || !is(table, Table))
          throw new Error(`memoryDb: no query table ${key}`);
        const name = getTableName(table);
        const find = (options: any = {}) => {
          let rows = rowsOf(table).filter(row =>
            evaluate(options.where, { [name]: row })
          );
          if (options.orderBy)
            rows = sortRows(
              rows.map(row => ({ [name]: row })),
              [options.orderBy].flat()
            ).map(scope => scope[name]!);
          return rows.map(row => {
            const out: Row = { ...row };
            if (options.with?.items && key === "sessionPlans")
              out.items = (state.tables.sessionPlanItems ?? []).filter(
                item => item.sessionPlanId === row.id
              );
            return out;
          });
        };
        return {
          findFirst: async (options?: any) => find(options)[0],
          findMany: async (options?: any) => find(options),
        };
      },
    }
  );

  const db: any = {
    /** The rows behind this handle, for fakes of functions that write raw SQL. */
    __memory: state,
    select,
    insert,
    update,
    query,
    async transaction<T>(work: (tx: any) => Promise<T>): Promise<T> {
      const snapshot = structuredClone(state.tables);
      const logLength = state.log.length;
      try {
        return await work(db);
      } catch (error) {
        state.tables = snapshot;
        state.log.length = logLength;
        throw error;
      }
    },
  };
  state.db = db;
  return state;
}

/** The schema key of a table (for messages in tests). */
export const tableKey = (table: unknown) => KEY_OF.get(table);
