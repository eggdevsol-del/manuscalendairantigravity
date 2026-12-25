// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql-proxy";
import * as schema from "../../drizzle/schema";

/* Who clients can find: the artist list and the profile a card opens ask the database for the same
   artists, so nobody is listed whose profile says "Artist not found". An artist with no booking link is
   in both, because setup never asks for one. Discover opens pages by their link, so it needs one too. */
const m = vi.hoisted(() => ({
  db: null as unknown,
  statements: [] as { sql: string; params: unknown[] }[],
}));
vi.mock("../db", () => ({ getDb: async () => m.db }));
vi.mock("../services/core", () => ({ getDb: async () => m.db }));

import { feedRouter } from "./feed";
import { getArtists } from "../services/userService";

const caller = (id: string, role = "client") =>
  feedRouter.createCaller({ user: { id, role }, req: {}, res: {} } as any);
const FINISHED = "`users`.`hasCompletedOnboarding` = ?";
const WITH_LINK = `(\`artistSettings\`.\`publicSlug\` is not null and ${FINISHED})`;

beforeEach(() => {
  m.statements = [];
  m.db = drizzle(
    async (sql, params) => {
      m.statements.push({ sql, params });
      return { rows: [] };
    },
    { schema, mode: "default" }
  );
});

describe("the artists clients can find", () => {
  it("lists artists with settings and finished setup, with or without a booking link", async () => {
    await getArtists();
    const [{ sql, params }] = m.statements;
    expect(sql).toContain("inner join `artistSettings`");
    expect(sql).not.toContain("left join");
    expect(sql).toContain(FINISHED);
    expect(sql).not.toContain("`publicSlug` is not null");
    expect(params).toEqual(["artist", 1]);
  });

  it("keeps Discover to those with a booking link", async () => {
    await caller("client").getDiscoverFeed({});
    expect(m.statements[0].sql).toContain(WITH_LINK);
  });

  it("gives an artist's work by the same rule, and none of an unfinished artist's", async () => {
    await expect(
      caller("client").getArtistFeed({ artistId: "mia" })
    ).resolves.toEqual({ cards: [] });
    // nothing past the first question is asked: the work itself is never read
    expect(m.statements).toHaveLength(1);
    const [{ sql, params }] = m.statements;
    expect(sql).toContain(
      `(\`users\`.\`id\` = ? and (${FINISHED} or \`users\`.\`id\` = ?))`
    );
    expect(params.slice(0, 3)).toEqual(["mia", 1, "client"]);
  });

  it("opens a profile by the rule of the list, and an artist's own whatever its state", async () => {
    await expect(
      caller("client").getArtistPublicProfile({ artistId: "mia" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const [{ sql, params }] = m.statements;
    expect(sql).toContain("inner join `artistSettings`");
    expect(sql).toContain(
      `(\`users\`.\`id\` = ? and (${FINISHED} or \`users\`.\`id\` = ?))`
    );
    expect(params.slice(0, 3)).toEqual(["mia", 1, "client"]);
  });
});
