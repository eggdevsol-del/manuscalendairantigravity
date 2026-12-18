/*
 * Test kit for the payouts router: a small in-memory MySQL stand-in. It renders the router's real drizzle
 * conditions with the MySQL dialect and evaluates them on fixture rows with SQL's three-valued logic
 * (NULL is neither true nor false), so a NOT IN that drops NULL rows fails here as it does in MySQL.
 * It understands only what the payouts queries use: AND/OR/NOT, comparisons, IS [NOT] NULL, [NOT] IN,
 * LIKE, EXISTS (SELECT 1 FROM t WHERE ...), COALESCE, ABS, CASE, + and -, SUM and COUNT, ORDER BY, LIMIT.
 * Not a test file: the payouts tests import it.
 */
import { getTableColumns, getTableName, is, SQL, sql } from "drizzle-orm";
import { MySqlDialect, type MySqlTable } from "drizzle-orm/mysql-core";

type Value = string | number | boolean | null;
type Row = Record<string, unknown>;
type Scope = Record<string, Row | null>;

type Node =
  | { k: "col"; table: string; column: string }
  | { k: "param"; i: number }
  | { k: "lit"; v: Value }
  | { k: "and" | "or"; a: Node; b: Node }
  | { k: "not"; a: Node }
  | { k: "cmp"; op: string; a: Node; b: Node }
  | { k: "isnull"; a: Node; not: boolean }
  | { k: "in"; a: Node; list: Node[]; not: boolean }
  | { k: "like"; a: Node; b: Node; not: boolean }
  | { k: "exists"; table: string; where: Node }
  | { k: "fn"; name: string; args: Node[] }
  | { k: "case"; whens: [Node, Node][]; else: Node | null }
  | { k: "arith"; op: "+" | "-"; a: Node; b: Node };

const dialect = new MySqlDialect();

function tokenize(text: string): string[] {
  const out: string[] = [];
  const re =
    /\s+|(`[^`]*`(?:\.`[^`]*`)?)|('(?:[^']|'')*')|(\d+)|(<>|<=|>=|[(),=<>?+\-*])|([A-Za-z_]+)/y;
  let m: RegExpExecArray | null;
  re.lastIndex = 0;
  while (re.lastIndex < text.length) {
    const at = re.lastIndex;
    m = re.exec(text);
    if (!m || re.lastIndex === at)
      throw new Error(`testkit cannot read SQL at: ${text.slice(at, at + 40)}`);
    const t = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5];
    if (t !== undefined) out.push(t);
  }
  return out;
}

function parse(text: string): Node {
  const t = tokenize(text);
  let p = 0;
  let param = 0;
  const peek = (o = 0) => t[p + o]?.toUpperCase();
  const take = (want?: string) => {
    const v = t[p++];
    if (want && v?.toUpperCase() !== want)
      throw new Error(`testkit expected ${want}, got ${v} in ${text}`);
    return v;
  };
  const expr = (): Node => or();
  const or = (): Node => {
    let a = and();
    while (peek() === "OR") {
      take();
      a = { k: "or", a, b: and() };
    }
    return a;
  };
  const and = (): Node => {
    let a = not();
    while (peek() === "AND") {
      take();
      a = { k: "and", a, b: not() };
    }
    return a;
  };
  const not = (): Node => {
    if (peek() === "NOT" && peek(1) !== "IN" && peek(1) !== "LIKE") {
      take();
      return { k: "not", a: not() };
    }
    return predicate();
  };
  const predicate = (): Node => {
    const a = additive();
    const op = peek();
    if (op === "IS") {
      take();
      const negate = peek() === "NOT";
      if (negate) take();
      take("NULL");
      return { k: "isnull", a, not: negate };
    }
    const negate = op === "NOT" && (peek(1) === "IN" || peek(1) === "LIKE");
    if (negate) take();
    if (peek() === "IN") {
      take();
      take("(");
      const list = [expr()];
      while (peek() === ",") {
        take();
        list.push(expr());
      }
      take(")");
      return { k: "in", a, list, not: negate };
    }
    if (peek() === "LIKE") {
      take();
      return { k: "like", a, b: additive(), not: negate };
    }
    if (["=", "<>", "<", "<=", ">", ">="].includes(op ?? ""))
      return { k: "cmp", op: take(), a, b: additive() };
    return a;
  };
  const additive = (): Node => {
    let a = primary();
    while (peek() === "+" || peek() === "-") {
      const op = take() as "+" | "-";
      a = { k: "arith", op, a, b: primary() };
    }
    return a;
  };
  const primary = (): Node => {
    const v = t[p];
    const u = peek();
    if (v === undefined) throw new Error(`testkit: SQL ended early: ${text}`);
    if (v === "(") {
      take();
      const e = expr();
      take(")");
      return e;
    }
    if (v === "?") {
      take();
      return { k: "param", i: param++ };
    }
    if (v.startsWith("'")) {
      take();
      return { k: "lit", v: v.slice(1, -1).replace(/''/g, "'") };
    }
    if (/^\d+$/.test(v)) {
      take();
      return { k: "lit", v: Number(v) };
    }
    if (v.startsWith("`")) {
      take();
      const parts = v.split("`.`").map(s => s.replace(/`/g, ""));
      if (parts.length !== 2)
        throw new Error(`testkit needs qualified columns: ${v} in ${text}`);
      return { k: "col", table: parts[0], column: parts[1] };
    }
    if (u === "NULL") {
      take();
      return { k: "lit", v: null };
    }
    if (u === "EXISTS") {
      take();
      take("(");
      take("SELECT");
      take("1");
      take("FROM");
      const table = take().replace(/`/g, "");
      take("WHERE");
      const where = expr();
      take(")");
      return { k: "exists", table, where };
    }
    if (u === "CASE") {
      take();
      const whens: [Node, Node][] = [];
      let otherwise: Node | null = null;
      while (peek() === "WHEN") {
        take();
        const w = expr();
        take("THEN");
        whens.push([w, expr()]);
      }
      if (peek() === "ELSE") {
        take();
        otherwise = expr();
      }
      take("END");
      return { k: "case", whens, else: otherwise };
    }
    if (["COALESCE", "ABS", "SUM", "COUNT"].includes(u ?? "")) {
      take();
      take("(");
      const args = [expr()];
      while (peek() === ",") {
        take();
        args.push(expr());
      }
      take(")");
      return { k: "fn", name: u!, args };
    }
    throw new Error(`testkit cannot read ${v} in ${text}`);
  };
  const node = expr();
  if (p !== t.length)
    throw new Error(`testkit left over: ${t.slice(p).join(" ")} in ${text}`);
  return node;
}

export interface FakeTable {
  table: MySqlTable;
  rows: Row[];
}

/** An in-memory database for the payouts router: select/from/leftJoin/where/orderBy/limit and query.*. */
export function createLedgerDb(o: {
  tables: FakeTable[];
  artistSettings?: () => unknown;
}) {
  const byName = new Map<string, { rows: Row[]; keys: Map<string, string> }>();
  for (const { table, rows } of o.tables) {
    const keys = new Map<string, string>();
    for (const [key, column] of Object.entries(getTableColumns(table)))
      keys.set((column as { name: string }).name, key);
    byName.set(getTableName(table), { rows, keys });
  }
  const tableOf = (name: string) => {
    const t = byName.get(name);
    if (!t) throw new Error(`testkit has no table ${name}`);
    return t;
  };

  const truth = (v: Value) =>
    v === null ? null : typeof v === "boolean" ? v : Number(v) !== 0;
  const fromBool = (b: boolean | null): Value => b;

  function evaluate(
    n: Node,
    scopes: Scope[],
    params: unknown[],
    group?: Scope[][]
  ): Value {
    const ev = (x: Node) => evaluate(x, scopes, params, group);
    switch (n.k) {
      case "col": {
        for (let i = scopes.length - 1; i >= 0; i--)
          if (n.table in scopes[i]) {
            const row = scopes[i][n.table];
            if (!row) return null;
            const key = tableOf(n.table).keys.get(n.column) ?? n.column;
            const v = row[key];
            return v === undefined ? null : (v as Value);
          }
        throw new Error(`testkit: ${n.table} is not in scope`);
      }
      case "param":
        return (params[n.i] ?? null) as Value;
      case "lit":
        return n.v;
      case "and": {
        const a = truth(ev(n.a));
        if (a === false) return false;
        const b = truth(ev(n.b));
        if (b === false) return false;
        return a === null || b === null ? null : true;
      }
      case "or": {
        const a = truth(ev(n.a));
        if (a === true) return true;
        const b = truth(ev(n.b));
        if (b === true) return true;
        return a === null || b === null ? null : false;
      }
      case "not": {
        const a = truth(ev(n.a));
        return a === null ? null : !a;
      }
      case "cmp": {
        const a = ev(n.a);
        const b = ev(n.b);
        if (a === null || b === null) return null;
        const [x, y] =
          typeof a === "number" || typeof b === "number"
            ? [Number(a), Number(b)]
            : [String(a), String(b)];
        return fromBool(
          n.op === "="
            ? x === y
            : n.op === "<>"
              ? x !== y
              : n.op === "<"
                ? x < y
                : n.op === "<="
                  ? x <= y
                  : n.op === ">"
                    ? x > y
                    : x >= y
        );
      }
      case "isnull": {
        const isNull = ev(n.a) === null;
        return n.not ? !isNull : isNull;
      }
      case "in": {
        const a = ev(n.a);
        let result: boolean | null;
        if (a === null) result = null;
        else {
          const values = n.list.map(ev);
          result = values.some(v => v !== null && String(v) === String(a))
            ? true
            : values.some(v => v === null)
              ? null
              : false;
        }
        return result === null ? null : n.not ? !result : result;
      }
      case "like": {
        const a = ev(n.a);
        const b = ev(n.b);
        if (a === null || b === null) return null;
        const re = new RegExp(
          "^" +
            String(b)
              .split("")
              .map(c =>
                c === "%"
                  ? ".*"
                  : c === "_"
                    ? "."
                    : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
              )
              .join("") +
            "$",
          "s"
        );
        const hit = re.test(String(a));
        return n.not ? !hit : hit;
      }
      case "exists":
        return tableOf(n.table).rows.some(
          row =>
            truth(
              evaluate(n.where, [...scopes, { [n.table]: row }], params, group)
            ) === true
        );
      case "fn": {
        if (n.name === "COALESCE") {
          for (const a of n.args) {
            const v = ev(a);
            if (v !== null) return v;
          }
          return null;
        }
        if (n.name === "ABS") {
          const v = ev(n.args[0]);
          return v === null ? null : Math.abs(Number(v));
        }
        if (!group) throw new Error(`testkit: ${n.name} outside an aggregate`);
        const values = group
          .map(s => evaluate(n.args[0], s, params))
          .filter(v => v !== null);
        if (n.name === "COUNT") return values.length;
        return values.length
          ? values.reduce<number>((sum, v) => sum + Number(v), 0)
          : null;
      }
      case "case": {
        for (const [w, then] of n.whens)
          if (truth(ev(w)) === true) return ev(then);
        return n.else ? ev(n.else) : null;
      }
      case "arith": {
        const a = ev(n.a);
        const b = ev(n.b);
        if (a === null || b === null) return null;
        return n.op === "+" ? Number(a) + Number(b) : Number(a) - Number(b);
      }
    }
  }

  const compile = (chunk: unknown) => {
    const q = dialect.sqlToQuery(is(chunk, SQL) ? chunk : sql`${chunk}`);
    return { node: parse(q.sql), params: q.params, text: q.sql };
  };
  const isAggregate = (n: Node): boolean =>
    n.k === "fn" && (n.name === "SUM" || n.name === "COUNT")
      ? true
      : Object.values(n).some(
          v =>
            (v && typeof v === "object" && "k" in (v as object)
              ? isAggregate(v as Node)
              : false) ||
            (Array.isArray(v) &&
              v.some(x =>
                Array.isArray(x)
                  ? x.some(y => isAggregate(y as Node))
                  : isAggregate(x as Node)
              ))
        );

  /** Every query the router ran, rendered: for assertions on the SQL itself. */
  const log: {
    where: string | null;
    params: unknown[];
    orderBy: string[];
    limit: number | null;
  }[] = [];

  function select(fields: Record<string, unknown>) {
    const state: {
      from?: string;
      joins: { table: string; on: unknown }[];
      where?: unknown;
      orderBy: unknown[];
      limit: number | null;
    } = { joins: [], orderBy: [], limit: null };
    const run = () => {
      const base = tableOf(state.from!);
      let scopes: Scope[][] = base.rows.map(row => [{ [state.from!]: row }]);
      for (const join of state.joins) {
        const on = compile(join.on);
        scopes = scopes.map(s => {
          const hit = tableOf(join.table).rows.find(
            row =>
              truth(
                evaluate(on.node, [...s, { [join.table]: row }], on.params)
              ) === true
          );
          return [...s, { [join.table]: hit ?? null }];
        });
      }
      const where = state.where ? compile(state.where) : null;
      log.push({
        where: where?.text ?? null,
        params: where?.params ?? [],
        orderBy: state.orderBy.map(o => dialect.sqlToQuery(o as SQL).sql),
        limit: state.limit,
      });
      if (where)
        scopes = scopes.filter(
          s => truth(evaluate(where.node, s, where.params)) === true
        );
      const order = state.orderBy.map(o => {
        const text = dialect.sqlToQuery(o as SQL).sql;
        const desc = / desc$/i.test(text);
        return { ...compile(sql.raw(text.replace(/ (asc|desc)$/i, ""))), desc };
      });
      scopes.sort((x, y) => {
        for (const o of order) {
          const a = evaluate(o.node, x, o.params);
          const b = evaluate(o.node, y, o.params);
          if (a === b) continue;
          const lessThan = a === null ? true : b === null ? false : a < b;
          return (lessThan ? -1 : 1) * (o.desc ? -1 : 1);
        }
        return 0;
      });
      const compiled = Object.entries(fields).map(
        ([key, field]) => [key, compile(field)] as const
      );
      if (compiled.some(([, c]) => isAggregate(c.node)))
        return [
          Object.fromEntries(
            compiled.map(([key, c]) => [
              key,
              evaluate(c.node, [], c.params, scopes),
            ])
          ),
        ];
      const limited =
        state.limit == null ? scopes : scopes.slice(0, state.limit);
      return limited.map(s =>
        Object.fromEntries(
          compiled.map(([key, c]) => {
            const v = evaluate(c.node, s, c.params);
            return [key, typeof v === "boolean" ? (v ? 1 : 0) : v];
          })
        )
      );
    };
    const builder = {
      from(table: MySqlTable) {
        state.from = getTableName(table);
        return builder;
      },
      leftJoin(table: MySqlTable, on: unknown) {
        state.joins.push({ table: getTableName(table), on });
        return builder;
      },
      where(condition: unknown) {
        state.where = condition;
        return builder;
      },
      orderBy(...order: unknown[]) {
        state.orderBy = order;
        return builder;
      },
      limit(n: number) {
        state.limit = n;
        return builder;
      },
      then<T>(resolve: (rows: Row[]) => T, reject?: (e: unknown) => T) {
        try {
          return Promise.resolve(resolve(run()));
        } catch (error) {
          return reject
            ? Promise.resolve(reject(error))
            : Promise.reject(error);
        }
      },
    };
    return builder;
  }

  return {
    db: {
      select,
      query: {
        artistSettings: {
          findFirst: async () => o.artistSettings?.() ?? null,
        },
      },
    },
    log,
  };
}
