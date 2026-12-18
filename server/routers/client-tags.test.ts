// @vitest-environment node
import { getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "../services/whereTestKit";

const m = vi.hoisted(() => ({
  fake: null as unknown as FakeDatabase,
  /** The database handed to the routers; the fake unless a test swaps it. */
  db: null as unknown,
  /** Who each artist really works with (getClientRelationships). */
  related: {} as Record<string, string[]>,
  /** Every table a permissive database was asked to read. */
  read: [] as string[],
  /** Gives a transaction MySQL's client_tags keys (set below, once the schema is loaded). */
  keyed: (tx: any) => tx,
  /** Runs once, right after the first relationship check: another device acting in between. */
  afterFirstCheck: null as null | (() => void),
}));
vi.mock("../services/core", () => ({
  getDb: async () => m.db,
  withDatabaseTransaction: (work: (db: unknown) => Promise<unknown>) =>
    m.fake.transaction(tx => work(m.keyed(tx))),
}));
vi.mock("../db", () => ({
  getDb: async () => m.db,
  getUser: async (id: string) =>
    m.fake.tables.users.find(u => u.id === id) ?? undefined,
  getConversationsForUser: async (id: string) =>
    m.fake.tables.conversations.filter(c => c.artistId === id),
}));
vi.mock("../services/safety", () => ({ messagingBlocked: async () => false }));
vi.mock("../services/pushService", () => ({
  hasActiveSubscription: async () => false,
}));
vi.mock("../services/rescheduledSittings", () => ({
  rescheduledSittingIds: async () => new Set<number>(),
}));
vi.mock("../services/userService", () => {
  const relationships = async (
    _db: unknown,
    artistId: string,
    ids: (string | null | undefined)[]
  ) => {
    const answer = {
      related: new Set(
        ids.filter((id): id is string =>
          (m.related[artistId] ?? []).includes(id as string)
        )
      ),
      unclaimed: new Set<string>(),
    };
    const after = m.afterFirstCheck;
    m.afterFirstCheck = null;
    after?.();
    return answer;
  };
  return {
    getClientRelationships: relationships,
    hasClientRelationship: async (db: unknown, artistId: string, id: string) =>
      (await relationships(db, artistId, [id])).related.has(id),
    shareStudio: async () => false,
  };
});

import { clientProfileRouter } from "./clientProfile";
import { conversationsRouter } from "./conversations";
import { keptEmailFromNotes, projectsRouter } from "./projects";
import { importedEmailNoteId } from "../services/dataImport";
import { and, eq } from "drizzle-orm";

/**
 * client_tags as MySQL holds it: the unique key compares tags the way the default collation does
 * (case and accents ignored), and both accounts must exist. A plain insert that breaks either fails
 * the way MySQL does; ON DUPLICATE KEY UPDATE turns a repeat into a no-op.
 */
m.keyed = (tx: any) => ({
  ...tx,
  insert: (table: unknown) => {
    if (table !== schema.clientTags) return tx.insert(table);
    return {
      values: (row: { artistId: string; clientId: string; tag: string }) => {
        const clash = async () => {
          const rows: { tag: string }[] = await tx
            .select()
            .from(schema.clientTags)
            .where(
              and(
                eq(schema.clientTags.artistId, row.artistId),
                eq(schema.clientTags.clientId, row.clientId)
              )
            );
          return rows.some(
            r =>
              r.tag.localeCompare(row.tag, undefined, {
                sensitivity: "base",
              }) === 0
          );
        };
        const insert = async (onDuplicate: boolean) => {
          const people: { id: string }[] = await tx
            .select()
            .from(schema.users)
            .where(eq(schema.users.id, row.clientId));
          if (people.length === 0)
            throw Object.assign(new Error("foreign key constraint fails"), {
              code: "ER_NO_REFERENCED_ROW_2",
            });
          if (await clash()) {
            if (onDuplicate) return [{ affectedRows: 0 }];
            throw Object.assign(
              new Error("Duplicate entry for key 'client_tags_unique'"),
              { code: "ER_DUP_ENTRY" }
            );
          }
          return tx.insert(table).values(row);
        };
        return {
          onDuplicateKeyUpdate: () => insert(true),
          then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
            insert(false).then(ok, fail),
        };
      },
    };
  },
});

const ctx = (id: string, role: string) =>
  ({ user: { id, role }, req: {}, res: {} }) as any;
const profile = (id = "artist", role = "artist") =>
  clientProfileRouter.createCaller(ctx(id, role));
const tag = (clientId: string, text: string, on: boolean, id = "artist") =>
  profile(id).setClientTag({ clientId, tag: text, on });

const user = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  email: `${id}@example.com`,
  phone: null,
  avatar: null,
  role: "client",
  ...over,
});
function world(tables: Record<string, Record<string, unknown>[]> = {}) {
  m.fake = fakeDatabase(
    {
      users: [
        user("artist", { role: "artist" }),
        user("other-artist", { role: "artist" }),
        user("mia"),
        user("stranger"),
      ],
      conversations: [
        { id: 1, artistId: "artist", clientId: "mia" },
        { id: 2, artistId: "other-artist", clientId: "mia" },
      ],
      client_tags: [],
      client_notes: [],
      appointments: [],
      consent_forms: [],
      leads: [],
      sessionPlans: [],
      waitlist_entries: [],
      ...tables,
    },
    schema
  );
  m.db = m.fake.db;
}
const stored = () => m.fake.tables.client_tags;

beforeEach(() => {
  m.related = { artist: ["mia"], "other-artist": ["mia"] };
  m.read = [];
  m.afterFirstCheck = null;
  world();
});

describe("clientProfile.setClientTag", () => {
  it("puts a tag on and takes it off, and a repeat changes nothing", async () => {
    expect(await tag("mia", "Latex allergy", true)).toEqual({
      tags: ["Latex allergy"],
    });
    expect(await tag("mia", "  latex   ALLERGY ", true)).toEqual({
      tags: ["Latex allergy"],
    });
    expect(stored()).toHaveLength(1);
    expect(stored()[0]).toMatchObject({
      artistId: "artist",
      clientId: "mia",
      tag: "Latex allergy",
    });
    expect(await tag("mia", "Faints", true)).toEqual({
      tags: ["Faints", "Latex allergy"],
    });
    // off matches whatever case it was written in
    expect(await tag("mia", "latex allergy", false)).toEqual({
      tags: ["Faints"],
    });
    expect(await tag("mia", "latex allergy", false)).toEqual({
      tags: ["Faints"],
    });
    expect(stored().map(r => r.tag)).toEqual(["Faints"]);
    expect(m.fake.locks).toContain("users:update");
  });

  it("treats a tag that differs only by accent or case as the same one, as the table's key does", async () => {
    expect(await tag("mia", "Cafe", true)).toEqual({ tags: ["Cafe"] });
    expect(await tag("mia", "CAFÉ", true)).toEqual({ tags: ["Cafe"] });
    expect(stored()).toHaveLength(1);
    expect(await tag("mia", "café", false)).toEqual({ tags: [] });
    expect(stored()).toHaveLength(0);
  });

  it("answers from what is stored after the write", async () => {
    m.fake.tables.client_tags.push({
      id: 50,
      artistId: "artist",
      clientId: "mia",
      tag: "Faints",
    });
    expect(await tag("mia", "Latex allergy", true)).toEqual({
      tags: ["Faints", "Latex allergy"],
    });
  });

  it("says calmly that the person has gone when Undo on another device removed them first", async () => {
    m.afterFirstCheck = () => {
      m.fake.tables.users = m.fake.tables.users.filter(u => u.id !== "mia");
      m.fake.tables.conversations = m.fake.tables.conversations.filter(
        c => c.clientId !== "mia"
      );
      m.related = { artist: [], "other-artist": [] };
    };
    await expect(tag("mia", "Faints", true)).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "This person is no longer in your list.",
    });
    expect(stored()).toHaveLength(0);
    expect(m.fake.locks).toEqual(["users:update", "users:share"]);
  });

  it("refuses under the lock when the artist no longer works with them", async () => {
    m.afterFirstCheck = () => {
      m.related = { artist: [], "other-artist": ["mia"] };
    };
    await expect(tag("mia", "Faints", true)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(stored()).toHaveLength(0);
  });

  it("keeps each artist's tags apart", async () => {
    await tag("mia", "Prefers quiet", true, "other-artist");
    expect(await tag("mia", "Faints", true)).toEqual({ tags: ["Faints"] });
    await tag("mia", "Prefers quiet", false);
    expect(stored().map(r => [r.artistId, r.tag])).toEqual([
      ["other-artist", "Prefers quiet"],
      ["artist", "Faints"],
    ]);
  });

  it("holds 20 tags a client, and lets a repeat or a removal through at the cap", async () => {
    for (let i = 1; i <= 20; i++) await tag("mia", `Tag ${i}`, true);
    await expect(tag("mia", "One more", true)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("up to 20 tags"),
    });
    expect(stored()).toHaveLength(20);
    expect((await tag("mia", "tag 7", true)).tags).toHaveLength(20);
    expect((await tag("mia", "Tag 7", false)).tags).toHaveLength(19);
    expect((await tag("mia", "One more", true)).tags).toHaveLength(20);
  });

  it("does not pass the cap when two taps race", async () => {
    for (let i = 1; i <= 19; i++) await tag("mia", `Tag ${i}`, true);
    const results = await Promise.allSettled([
      tag("mia", "Last A", true),
      tag("mia", "Last B", true),
    ]);
    expect(results.map(r => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(stored()).toHaveLength(20);
  });

  it("refuses a blank or long tag", async () => {
    await expect(tag("mia", "   ", true)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(tag("mia", "x".repeat(41), true)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(stored()).toHaveLength(0);
  });

  it("is not open to a client, even about themselves", async () => {
    await expect(tag("mia", "Faints", true, "mia")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      profile("mia", "client").setClientTag({
        clientId: "stranger",
        tag: "x",
        on: true,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(stored()).toHaveLength(0);
  });

  it("refuses someone who is not the artist's client, and the artist themselves", async () => {
    await expect(tag("stranger", "Faints", true)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(tag("artist", "Faints", true)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(stored()).toHaveLength(0);
  });
});

describe("where tags are read", () => {
  beforeEach(() => {
    world({
      client_tags: [
        { id: 1, artistId: "artist", clientId: "mia", tag: "Latex allergy" },
        { id: 2, artistId: "artist", clientId: "mia", tag: "Blood thinners" },
        { id: 3, artistId: "other-artist", clientId: "mia", tag: "Faints" },
      ],
    });
  });

  it("puts the artist's own tags on their client list", async () => {
    const rows = await conversationsRouter
      .createCaller(ctx("artist", "artist"))
      .getClients();
    expect(rows.find(r => r?.id === "mia")?.tags).toEqual([
      "Blood thinners",
      "Latex allergy",
    ]);
  });

  it("puts the artist's own tags on the client card, and none of another artist's", async () => {
    const card = await projectsRouter
      .createCaller(ctx("other-artist", "artist"))
      .clientWorkspace({ clientId: "mia" });
    expect(card.tags).toEqual(["Faints"]);
  });

  it("never gives a client their tags through their own profile", async () => {
    const own = await profile("mia", "client").getProfile();
    expect(own).not.toHaveProperty("tags");
    expect(JSON.stringify(own)).not.toMatch(/Latex|Blood|Faints/);
  });

  it("never gives a client tags in the project summary, and never reads them for it", async () => {
    // a permissive database: every read answers with that table's rows
    const rows = new Map<string, any[]>(
      Object.entries(m.fake.tables).map(([name, list]) => [name, list])
    );
    m.db = {
      query: {
        conversations: {
          findFirst: async () => ({
            id: 1,
            artistId: "artist",
            clientId: "mia",
          }),
        },
        artistSettings: { findFirst: async () => null },
        sessionPlans: { findMany: async () => [] },
      },
      select: () => ({
        from: (table: Parameters<typeof getTableName>[0]) => {
          const name = getTableName(table);
          m.read.push(name);
          const result: any = {
            where: () => result,
            orderBy: () => result,
            limit: () => result,
            then: (resolve: (v: unknown) => unknown) =>
              Promise.resolve(rows.get(name) ?? []).then(resolve),
          };
          return result;
        },
      }),
    };
    const summary = await projectsRouter
      .createCaller(ctx("mia", "client"))
      .summary({ conversationId: 1 });
    expect(summary).not.toHaveProperty("tags");
    expect(JSON.stringify(summary)).not.toMatch(/Latex|Blood|Faints/);
    expect(m.read).not.toContain("client_tags");
  });

  it("refuses the client list and the card to a client", async () => {
    await expect(
      conversationsRouter.createCaller(ctx("mia", "client")).getClients()
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      projectsRouter
        .createCaller(ctx("mia", "client"))
        .clientWorkspace({ clientId: "mia" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("the kept email on the client card", () => {
  it("is the record's own email when it has one", async () => {
    const card = await projectsRouter
      .createCaller(ctx("artist", "artist"))
      .clientWorkspace({ clientId: "mia" });
    expect(card.keptEmail).toBe("mia@example.com");
  });

  it("is the address in the artist's kept-email note when the record has none", async () => {
    world({
      users: [
        user("artist", { role: "artist" }),
        user("other-artist", { role: "artist" }),
        user("mia", { email: null }),
      ],
      client_notes: [
        {
          id: importedEmailNoteId("artist", "mia@work.example"),
          artistId: "artist",
          clientId: "mia",
          note: "Email: mia@work.example",
        },
        // another artist's note never shows on this artist's card
        {
          id: importedEmailNoteId("other-artist", "x@example.com"),
          artistId: "other-artist",
          clientId: "mia",
          note: "Email: x@example.com",
        },
      ],
    });
    const card = await projectsRouter
      .createCaller(ctx("artist", "artist"))
      .clientWorkspace({ clientId: "mia" });
    expect(card.keptEmail).toBe("mia@work.example");
    expect(card.client?.email).toBeNull();
  });

  it("reads only kept-email notes, from an add or an import", () => {
    expect(
      keptEmailFromNotes([
        { id: "n1", note: "Email: not-kept@example.com" },
        { id: "imp_email_1", note: "Email from import: a@example.com" },
      ])
    ).toBe("a@example.com");
    expect(keptEmailFromNotes([{ id: "imp_email_2", note: "hello" }])).toBe(
      null
    );
    expect(keptEmailFromNotes([])).toBe(null);
  });
});
