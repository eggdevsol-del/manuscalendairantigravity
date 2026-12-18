// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, type SQL } from "drizzle-orm";

const mocks = vi.hoisted(() => ({
  database: vi.fn(),
  queries: [] as {
    sql: string;
    params: unknown[];
    limit: number;
    from: string;
    join: string;
    order: string;
  }[],
}));
vi.mock("../services/safety", () => ({
  messagingBlocked: async () => false,
}));
vi.mock("../db", () => ({}));
vi.mock("../services/core", () => ({
  getDb: mocks.database,
  withDatabaseTransaction: () => {
    throw new Error("search never writes");
  },
}));
vi.mock("../services/pushService", () => ({}));
vi.mock("../services/userService", () => ({
  getClientRelationships: vi.fn(),
  shareStudio: vi.fn(),
}));
import { renderWhere } from "../services/whereTestKit";
import {
  conversationsRouter,
  containsPattern,
  searchSnippet,
  SEARCH_SNIPPET_MAX,
} from "./conversations";
import { seedPractice } from "../../shared/practice";
import {
  CONTROL_QUERIES,
  PRACTICE_ARTIST,
  PracticeRefusal,
  queryPracticeControl,
} from "../../shared/practiceControls";

type Row = {
  id: number;
  conversationId: number;
  senderId: string;
  content: string;
  messageType: string;
  createdAt: string | null;
};

const conversations = [
  { id: 1, artistId: "artist", clientId: "mia" },
  { id: 2, artistId: "artist", clientId: "kai" },
  // someone else's thread: never searched
  { id: 3, artistId: "other-artist", clientId: "lena" },
];
let rows: Row[] = [];
const msg = (
  id: number,
  conversationId: number,
  senderId: string,
  content: string,
  messageType = "text",
  createdAt: string | null = `2026-12-${String(id).padStart(2, "0")} 09:00:00`
): Row => ({ id, conversationId, senderId, content, messageType, createdAt });

/** MySQL's LIKE with backslash as the escape character, ignoring case as utf8mb4_0900_ai_ci does. */
function mysqlLike(value: string, pattern: string) {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length) {
      source += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (ch === "%") source += "[\\s\\S]*";
    else if (ch === "_") source += "[\\s\\S]";
    else source += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "iu").test(value);
}

/** The exact condition the procedure must send; the fake only answers this shape. */
const EXPECTED_WHERE =
  "((`conversations`.`artistId` = ? or `conversations`.`clientId` = ?) and `messages`.`messageType` = ? and `messages`.`content` LIKE ? ESCAPE '\\\\')";

/** The join and the order the procedure must send: messages to their own conversation, newest first. */
const EXPECTED_FROM = "`messages`";
const EXPECTED_JOIN =
  "`conversations` on `conversations`.`id` = `messages`.`conversationId`";
const EXPECTED_ORDER = "`messages`.`createdAt` desc, `messages`.`id` desc";

/** A database that runs the search the way MySQL would, over `rows` joined to `conversations`. */
function fakeDatabase() {
  let where: SQL | undefined;
  let from = "";
  let join = "";
  let order = "";
  const chain = {
    select: () => chain,
    from: (table: Parameters<typeof getTableName>[0]) => {
      from = `\`${getTableName(table)}\``;
      return chain;
    },
    innerJoin: (table: Parameters<typeof getTableName>[0], on: SQL) => {
      join = `\`${getTableName(table)}\` on ${renderWhere(on).sql}`;
      return chain;
    },
    where: (condition: SQL) => {
      where = condition;
      return chain;
    },
    orderBy: (...columns: SQL[]) => {
      order = columns.map(column => renderWhere(column).sql).join(", ");
      return chain;
    },
    limit: async (limit: number) => {
      const { sql, params } = renderWhere(where);
      mocks.queries.push({ sql, params, limit, from, join, order });
      if (
        from !== EXPECTED_FROM ||
        join !== EXPECTED_JOIN ||
        order !== EXPECTED_ORDER ||
        sql !== EXPECTED_WHERE
      )
        throw new Error(
          `unexpected search query: from ${from} join ${join} where ${sql} order by ${order}`
        );
      const [artistId, clientId, messageType, pattern] = params as string[];
      return rows
        .filter(r => {
          const c = conversations.find(c => c.id === r.conversationId);
          return (
            !!c &&
            (c.artistId === artistId || c.clientId === clientId) &&
            r.messageType === messageType &&
            mysqlLike(r.content, pattern)
          );
        })
        .sort(
          (a, b) =>
            String(b.createdAt ?? "").localeCompare(
              String(a.createdAt ?? "")
            ) || b.id - a.id
        )
        .slice(0, limit)
        .map(({ messageType: _type, ...row }) => row);
    },
  };
  return chain;
}

const caller = (role: string, id: string) =>
  conversationsRouter.createCaller({
    user: { id, role },
    req: {},
    res: {},
  } as any);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.queries = [];
  mocks.database.mockImplementation(async () => fakeDatabase());
  rows = [
    msg(1, 1, "mia", "Can I move my sitting to Friday?"),
    msg(2, 1, "artist", "Friday works, see you at 10"),
    msg(3, 2, "kai", "Is the deposit refundable?"),
    msg(4, 3, "lena", "Friday at the other studio"),
    msg(5, 1, "artist", "Deposit paid for Friday", "system"),
    msg(6, 1, "artist", "Friday plan", "session_plan"),
    msg(7, 2, "artist", "50% off this week"),
    msg(8, 2, "kai", "file_name.png"),
    msg(9, 2, "kai", "C:\\tattoo\\stencil"),
    msg(10, 2, "kai", "fileXname.png"),
  ];
});

describe("conversations.search", () => {
  it("finds the caller's own written messages, newest first, with no identity", async () => {
    const hits = await caller("artist", "artist").search({ q: "friday" });
    expect(hits).toEqual([
      {
        messageId: 2,
        conversationId: 1,
        createdAt: "2026-12-02T09:00:00.000Z",
        fromMe: true,
        snippet: "Friday works, see you at 10",
      },
      {
        messageId: 1,
        conversationId: 1,
        createdAt: "2026-12-01T09:00:00.000Z",
        fromMe: false,
        snippet: "Can I move my sitting to Friday?",
      },
    ]);
    for (const hit of hits)
      expect(Object.keys(hit).sort()).toEqual([
        "conversationId",
        "createdAt",
        "fromMe",
        "messageId",
        "snippet",
      ]);
  });

  it("never returns another person's conversations", async () => {
    // Lena's thread with another artist says Friday too
    const artist = await caller("artist", "artist").search({ q: "Friday" });
    expect(artist.map(h => h.conversationId)).not.toContain(3);
    const lena = await caller("client", "lena").search({ q: "Friday" });
    expect(lena.map(h => h.messageId)).toEqual([4]);
    // a client only reads their own thread with the artist, not the artist's other clients
    const kai = await caller("client", "kai").search({ q: "fri" });
    expect(kai).toEqual([]);
    const stranger = await caller("client", "nobody").search({ q: "Friday" });
    expect(stranger).toEqual([]);
    // both participant columns are asked with the caller's own id
    expect(mocks.queries.at(-1)!.params.slice(0, 2)).toEqual([
      "nobody",
      "nobody",
    ]);
  });

  it("leaves out system, payment and quote lines", async () => {
    const hits = await caller("artist", "artist").search({ q: "deposit" });
    expect(hits.map(h => h.messageId)).toEqual([3]);
    const plan = await caller("artist", "artist").search({ q: "plan" });
    expect(plan).toEqual([]);
    expect(mocks.queries.at(-1)!.params[2]).toBe("text");
  });

  it("takes %, _ and backslash literally", async () => {
    expect(containsPattern("50%")).toBe("%50\\%%");
    expect(containsPattern("a_b")).toBe("%a\\_b%");
    expect(containsPattern("a\\b")).toBe("%a\\\\b%");
    const search = caller("artist", "artist").search;
    expect((await search({ q: "%%" })).map(h => h.messageId)).toEqual([]);
    expect((await search({ q: "0%" })).map(h => h.messageId)).toEqual([7]);
    expect((await search({ q: "e_n" })).map(h => h.messageId)).toEqual([8]);
    expect((await search({ q: "__" })).map(h => h.messageId)).toEqual([]);
    expect((await search({ q: "\\t" })).map(h => h.messageId)).toEqual([9]);
    expect((await search({ q: "\\\\" })).map(h => h.messageId)).toEqual([]);
  });

  it("trims the words and refuses fewer than 2 characters or more than 100", async () => {
    const search = caller("artist", "artist").search;
    for (const q of ["", "a", "  a  ", "x".repeat(101)])
      await expect(search({ q })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    expect(mocks.queries).toEqual([]);
    await search({ q: "  fr  " });
    expect(mocks.queries[0].params[3]).toBe("%fr%");
  });

  it("returns 20 by default and never more than 50", async () => {
    rows = Array.from({ length: 80 }, (_, i) =>
      msg(100 + i, 1, "mia", `see you soon ${i}`, "text", null)
    );
    const search = caller("artist", "artist").search;
    expect(await search({ q: "soon" })).toHaveLength(20);
    expect(await search({ q: "soon", limit: 50 })).toHaveLength(50);
    await expect(search({ q: "soon", limit: 51 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(search({ q: "soon", limit: 0 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(mocks.queries.map(q => q.limit)).toEqual([20, 50]);
    // same times: the newer id first, and a missing time reads as null
    const hits = await search({ q: "soon", limit: 2 });
    expect(hits.map(h => [h.messageId, h.createdAt])).toEqual([
      [179, null],
      [178, null],
    ]);
  });

  it("joins each message to its own conversation and orders newest first", async () => {
    await caller("artist", "artist").search({ q: "friday" });
    expect(mocks.queries).toHaveLength(1);
    expect(mocks.queries[0]).toMatchObject({
      from: "`messages`",
      join: "`conversations` on `conversations`.`id` = `messages`.`conversationId`",
      order: "`messages`.`createdAt` desc, `messages`.`id` desc",
    });
  });

  it("is refused while the database is down, with nothing leaked", async () => {
    mocks.database.mockResolvedValue(null);
    await expect(
      caller("artist", "artist").search({ q: "friday" })
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});

describe("the search snippet", () => {
  it("keeps a short message whole, with spaces folded", () => {
    expect(searchSnippet("  see\n\nyou   Friday ", "friday")).toBe(
      "see you Friday"
    );
  });

  it("cuts a long message to 140 characters around the first match", () => {
    const text = `${"a".repeat(300)} needle ${"b".repeat(300)}`;
    const snippet = searchSnippet(text, "NEEDLE");
    expect(Array.from(snippet).length).toBeLessThanOrEqual(SEARCH_SNIPPET_MAX);
    expect(snippet).toContain("needle");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
  });

  it("starts at the beginning or ends at the end when the match is near one", () => {
    const text = `needle ${"b".repeat(300)}`;
    const start = searchSnippet(text, "needle");
    expect(start.startsWith("needle")).toBe(true);
    expect(start.endsWith("…")).toBe(true);
    expect(Array.from(start).length).toBe(SEARCH_SNIPPET_MAX);
    const end = searchSnippet(`${"a".repeat(300)} needle`, "needle");
    expect(end.startsWith("…")).toBe(true);
    expect(end.endsWith("needle")).toBe(true);
  });

  it("finds words typed with extra spaces in the folded text", () => {
    const text = `${"a".repeat(400)} see  you\tFriday ${"b".repeat(200)}`;
    for (const q of ["see  you", "see\tyou friday", " SEE   YOU "]) {
      const snippet = searchSnippet(text, q);
      expect(snippet).toContain("see you");
      expect(snippet.startsWith("…")).toBe(true);
      expect(Array.from(snippet).length).toBeLessThanOrEqual(
        SEARCH_SNIPPET_MAX
      );
    }
  });

  it("never splits an emoji and shows the start when the match is not visible to lower-casing", () => {
    const text = `${"\u{1F600}".repeat(200)} cafe`;
    const snippet = searchSnippet(text, "café");
    expect(snippet.startsWith("\u{1F600}")).toBe(true);
    expect(Array.from(snippet).length).toBe(SEARCH_SNIPPET_MAX);
    expect(snippet).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
});

describe("practice: conversations.search", () => {
  it("is a practice control", () => {
    expect(CONTROL_QUERIES).toContain("conversations.search");
  });

  it("finds the practice thread's written words, newest first, as the server shapes them", () => {
    const s = seedPractice();
    s.messages = [
      { from: "Client", text: "Hi, I'd love a fine line swallow" },
      { from: "Artist", text: "A swallow sounds lovely" },
      { from: "Client", text: "50% bigger please" },
    ] as typeof s.messages;
    s.sandbox = {
      messageDetails: { 1: { messageType: "system", metadata: null } },
    } as typeof s.sandbox;
    const hits = queryPracticeControl(s, "conversations.search", {
      q: "SWALLOW",
    });
    expect(hits).toEqual([
      {
        messageId: 1,
        conversationId: 1,
        createdAt: expect.any(String),
        fromMe: false,
        snippet: "Hi, I'd love a fine line swallow",
      },
    ]);
    const own = queryPracticeControl(s, "conversations.search", {
      q: "0% big",
    });
    expect(own.map((h: any) => h.messageId)).toEqual([3]);
    expect(PRACTICE_ARTIST).toBeTruthy();
    expect(
      queryPracticeControl(s, "conversations.search", { q: "nothing here" })
    ).toEqual([]);
  });

  it("finds words typed with extra spaces in the folded snippet, as the server does", () => {
    const s = seedPractice();
    const long = `${"a".repeat(400)} see  you Friday ${"b".repeat(200)}`;
    s.messages = [{ from: "Client", text: long }] as typeof s.messages;
    const [hit] = queryPracticeControl(s, "conversations.search", {
      q: "see  you",
    });
    expect(hit.snippet).toBe(searchSnippet(long, "see  you"));
    expect(hit.snippet).toContain("see you Friday");
  });

  it("uses the server's snippet and limits", () => {
    const s = seedPractice();
    const long = `${"a".repeat(300)} needle ${"b".repeat(300)}`;
    s.messages = Array.from({ length: 60 }, () => ({
      from: "Artist",
      text: long,
    })) as typeof s.messages;
    const hits = queryPracticeControl(s, "conversations.search", {
      q: "needle",
    });
    expect(hits).toHaveLength(20);
    expect(hits[0].messageId).toBe(60);
    expect(hits[0].fromMe).toBe(true);
    expect(hits[0].snippet).toBe(searchSnippet(long, "needle"));
    expect(
      queryPracticeControl(s, "conversations.search", {
        q: "needle",
        limit: 50,
      })
    ).toHaveLength(50);
    for (const input of [{ q: "n" }, { q: "needle", limit: 51 }])
      expect(() =>
        queryPracticeControl(s, "conversations.search", input)
      ).toThrow(PracticeRefusal);
  });
});
