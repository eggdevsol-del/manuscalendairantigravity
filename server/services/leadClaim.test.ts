// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as schema from "../../drizzle/schema";
import {
  CLAIM_BUSY,
  CLAIM_LINKS_PER_DAY,
  CLAIM_LINK_SUBJECT,
  claimLinksBefore,
  claimLinkEmail,
  claimLinkUrl,
  claimLinkUsable,
  claimToken,
  claimTokenId,
  issueClaimLink,
  linkLeadToUser,
  lockClaimLinks,
  mysqlDateTime,
  retryClaimOnDeadlock,
  verifyClaimToken,
} from "./leadClaim";

const nonce = "a".repeat(64);
const now = new Date("2026-12-19T00:00:00.000Z");
const link = (over: Partial<schema.SelectLeadClaimLink> = {}) => ({
  id: 41,
  nonce,
  usedAt: null,
  expiresAt: "2026-12-26 00:00:00",
  ...over,
});

afterEach(() => vi.unstubAllEnvs());

describe("claim tokens", () => {
  it("are the same for the same row every time, and differ by row and nonce", () => {
    const token = claimToken(41, nonce);
    expect(claimToken(41, nonce)).toBe(token);
    expect(token).toMatch(/^41\.[A-Za-z0-9_-]{43}$/);
    expect(claimToken(42, nonce)).not.toBe(token);
    expect(claimToken(41, "b".repeat(64))).not.toBe(token);
    // the nonce is not readable from the token
    expect(token).not.toContain(nonce.slice(0, 8));
  });

  it("are usable for their own unused, unexpired row", () => {
    expect(claimLinkUsable(claimToken(41, nonce), link(), now)).toBe(true);
  });

  it("refuse a tampered MAC", () => {
    const token = claimToken(41, nonce);
    // The MAC's first character carries six data bits; the last carries only four plus padding, so
    // swapping A and B there can decode to the very same MAC.
    const i = token.indexOf(".") + 1;
    const tampered =
      token.slice(0, i) + (token[i] === "A" ? "B" : "A") + token.slice(i + 1);
    expect(tampered).not.toBe(token);
    expect(verifyClaimToken(tampered, link())).toBe(false);
    expect(claimLinkUsable(tampered, link(), now)).toBe(false);
  });

  it("refuse a tampered MAC whatever the token ends with", () => {
    // Many nonces, so tokens ending in A and in B are both met; each is refused at its first character.
    const endings = new Set<string>();
    for (let n = 0; n < 200; n++) {
      const rowNonce = n.toString(16).padStart(64, "0");
      const token = claimToken(41, rowNonce);
      endings.add(token.at(-1)!);
      const i = token.indexOf(".") + 1;
      const tampered =
        token.slice(0, i) + (token[i] === "A" ? "B" : "A") + token.slice(i + 1);
      expect(verifyClaimToken(tampered, link({ nonce: rowNonce }))).toBe(false);
    }
    expect(endings.size).toBeGreaterThan(1);
  });

  it("refuse someone else's id, even with a MAC that is genuine for another row", () => {
    const other = claimToken(42, nonce);
    expect(verifyClaimToken(other, link())).toBe(false);
    // the id swapped onto row 41's MAC
    const swapped = `42.${claimToken(41, nonce).split(".")[1]}`;
    expect(verifyClaimToken(swapped, link({ id: 42 }))).toBe(false);
  });

  it("refuse an expired link, at the very second it expires", () => {
    const token = claimToken(41, nonce);
    expect(
      claimLinkUsable(token, link({ expiresAt: mysqlDateTime(now) }), now)
    ).toBe(false);
    expect(
      claimLinkUsable(token, link({ expiresAt: "2026-12-18 23:59:59" }), now)
    ).toBe(false);
  });

  it("refuse a used link", () => {
    expect(
      claimLinkUsable(
        claimToken(41, nonce),
        link({ usedAt: "2026-12-18 10:00:00" }),
        now
      )
    ).toBe(false);
  });

  it("read nothing from malformed or oversized input", () => {
    for (const bad of [
      "",
      "41",
      "41.",
      "0.abc",
      "-1.abc",
      `41.${"A".repeat(42)}`,
      `41.${"A".repeat(44)}`,
      `99999999999.${"A".repeat(43)}`,
      `41.${"A".repeat(43)}\n`,
      "x".repeat(301),
    ])
      expect(claimTokenId(bad), JSON.stringify(bad.slice(0, 20))).toBeNull();
    expect(claimTokenId(claimToken(41, nonce))).toBe(41);
  });
});

describe("the claim email", () => {
  it("links to /claim on APP_URL with the rebuilt token, the expiry and the ignore line", () => {
    vi.stubEnv("APP_URL", "https://app.example.test/");
    const email = claimLinkEmail(
      {
        id: 41,
        nonce,
        email: "sam@example.com",
        expiresAt: "2026-12-26 00:00:00",
      },
      {
        artistName: "Mia Rossi",
        expiresLabel: "Saturday 26 December, 10:00 AM AEST",
      }
    );
    expect(email.to).toBe("sam@example.com");
    expect(email.subject).toBe(CLAIM_LINK_SUBJECT);
    expect(email.body).toContain(
      `https://app.example.test/claim?t=${encodeURIComponent(claimToken(41, nonce))}`
    );
    expect(email.body).toContain("Saturday 26 December, 10:00 AM AEST");
    expect(email.body).toContain("Mia Rossi");
    expect(email.body).toContain(
      "If you didn't send a request, ignore this email."
    );
  });

  it("is not built without APP_URL, so the outbox retries instead of mailing a wrong host", () => {
    vi.stubEnv("APP_URL", "");
    vi.stubEnv("VITE_APP_URL", "");
    expect(() => claimLinkUrl("41.x")).toThrow("APP_URL");
  });
});

/** A database that renders each where clause, answers the count, and records inserts and updates. */
function fakeDb(recent: number) {
  const dialect = new MySqlDialect();
  const record = {
    counted: [] as { sql: string; params: unknown[] }[],
    inserts: [] as { table: unknown; value: any }[],
    updates: [] as { table: unknown; set: any; params: unknown[] }[],
  };
  const db = {
    select: () => ({
      from: () => ({
        where: async (condition: any) => {
          record.counted.push(dialect.sqlToQuery(condition));
          return [{ n: recent }];
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: async (value: any) => {
        record.inserts.push({ table, value });
        return [{ insertId: 500 + record.inserts.length }];
      },
    }),
    update: (table: unknown) => ({
      set: (set: any) => ({
        where: async (condition: any) => {
          record.updates.push({
            table,
            set,
            params: dialect.sqlToQuery(condition).params,
          });
        },
      }),
    }),
  };
  return { db: db as any, record };
}

describe("issueClaimLink", () => {
  it("writes the row and an outbox job naming only its id, for the address in lower case", async () => {
    const { db, record } = fakeDb(CLAIM_LINKS_PER_DAY - 1);
    const id = await issueClaimLink(db, {
      leadId: 7,
      email: " Sam@Example.com ",
      now,
    });
    expect(id).toBe(501);
    const [row, job] = record.inserts;
    expect(row.table).toBe(schema.leadClaimLinks);
    expect(row.value).toMatchObject({
      leadId: 7,
      email: "sam@example.com",
      expiresAt: "2026-12-26 00:00:00",
      createdAt: "2026-12-19 00:00:00",
    });
    expect(row.value.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(job.table).toBe(schema.notificationOutbox);
    expect(job.value.eventType).toBe("lead_claim_link");
    expect(JSON.parse(job.value.payloadJson)).toEqual({ claimId: 501 });
    // the count is for this address over the last 24 hours
    expect(record.counted[0].params).toEqual([
      "sam@example.com",
      "2026-12-18 00:00:00",
    ]);
  });

  it("writes nothing once the address had 3 links in 24 hours", async () => {
    const { db, record } = fakeDb(CLAIM_LINKS_PER_DAY);
    expect(await issueClaimLink(db, { leadId: 7, email: "a@b.co", now })).toBe(
      null
    );
    expect(record.inserts).toEqual([]);
  });
});

describe("linkLeadToUser", () => {
  it("moves the lead, its conversation and its consultation to the client", async () => {
    const { db, record } = fakeDb(0);
    await linkLeadToUser(
      db,
      { id: 7, conversationId: 101, consultationId: 9 },
      "user_1"
    );
    expect(record.updates).toEqual([
      { table: schema.leads, set: { clientId: "user_1" }, params: [7] },
      {
        table: schema.conversations,
        set: { clientId: "user_1" },
        params: [101],
      },
      { table: schema.consultations, set: { clientId: "user_1" }, params: [9] },
    ]);
  });

  it("moves the request summary and its photo grids to the client, and nothing else", async () => {
    const dialect = new MySqlDialect();
    const updates: {
      table: unknown;
      set: any;
      sql: string;
      params: unknown[];
    }[] = [];
    const db = {
      update: (table: unknown) => ({
        set: (set: any) => ({
          where: async (condition: any) => {
            const query = dialect.sqlToQuery(condition);
            updates.push({ table, set, ...query });
          },
        }),
      }),
    } as any;
    await linkLeadToUser(
      db,
      {
        id: 7,
        artistId: "artist_1",
        conversationId: 101,
        consultationId: 9,
        createdAt: "2026-12-19 03:04:05",
      },
      "user_1"
    );
    const moved = updates.filter(u => u.table === schema.messages);
    expect(moved).toHaveLength(1);
    const [update] = moved;
    expect(update.set.senderId).toBe("user_1");
    // this one conversation, rows the artist's id wrote, system rows only, written at submission
    expect(update.params).toEqual([
      101,
      "artist_1",
      "system",
      "2026-12-19 03:04:05",
    ]);
    expect(update.sql).toContain("`messages`.`conversationId` = ?");
    expect(update.sql).toContain("`messages`.`senderId` = ?");
    expect(update.sql).toContain("`messages`.`messageType` = ?");
    // nothing written after the lead: a later artist 'system' grid or booking_request row stays theirs
    expect(update.sql).toContain("`messages`.`createdAt` <= ?");
    // the summary by its metadata, the grids by their content; an older summary has no metadata
    expect(update.sql).toContain(
      "JSON_VALID(`messages`.`metadata`) AND JSON_UNQUOTE(JSON_EXTRACT(`messages`.`metadata`, '$.type')) = 'booking_request'"
    );
    expect(update.sql).toContain(
      "JSON_VALID(`messages`.`content`) AND JSON_UNQUOTE(JSON_EXTRACT(`messages`.`content`, '$.type')) IN ('reference_grid', 'placement_grid')"
    );
    // the lead, conversation and consultation still move first, in the same transaction
    expect(updates.map(u => u.table)).toEqual([
      schema.leads,
      schema.conversations,
      schema.consultations,
      schema.messages,
    ]);
  });

  it("marks the moved rows read for the artist, once, the way markMessagesAsRead does", async () => {
    const dialect = new MySqlDialect();
    const sets: any[] = [];
    const db = {
      update: (table: unknown) => ({
        set: (set: any) => ({
          where: async () => {
            if (table === schema.messages) sets.push(set);
          },
        }),
      }),
    } as any;
    await linkLeadToUser(
      db,
      {
        id: 7,
        artistId: "artist_1",
        conversationId: 101,
        createdAt: "2026-12-19 03:04:05",
      },
      "user_1"
    );
    expect(sets).toHaveLength(1);
    const readBy = dialect.sqlToQuery(sets[0].readBy);
    const readers =
      "IF(JSON_VALID(`messages`.`readBy`), `messages`.`readBy`, JSON_ARRAY())";
    // an artist already among the readers is not added twice
    expect(readBy.sql).toBe(
      `IF(JSON_CONTAINS(${readers}, JSON_QUOTE(?)), \`messages\`.\`readBy\`, JSON_ARRAY_APPEND(${readers}, '$', ?))`
    );
    expect(readBy.params).toEqual(["artist_1", "artist_1"]);
  });

  it("asks a second claim of the same lead for the same rows only, so nothing new moves", async () => {
    const dialect = new MySqlDialect();
    const wheres: { sql: string; params: unknown[] }[] = [];
    const db = {
      update: (table: unknown) => ({
        set: () => ({
          where: async (condition: any) => {
            if (table === schema.messages)
              wheres.push(dialect.sqlToQuery(condition));
          },
        }),
      }),
    } as any;
    const lead = {
      id: 7,
      artistId: "artist_1",
      conversationId: 101,
      createdAt: "2026-12-19 03:04:05",
    };
    await linkLeadToUser(db, lead, "user_1");
    await linkLeadToUser(db, lead, "user_1");
    // Moved rows now carry the client's id, so the artist's-id test skips them; anything the artist
    // wrote since is newer than the lead. Both calls are bounded by the lead's own creation time.
    expect(wheres).toHaveLength(2);
    expect(wheres[1]).toEqual(wheres[0]);
    expect(wheres[1].params).toContain("artist_1");
    expect(wheres[1].params).toContain("2026-12-19 03:04:05");
  });

  it("moves no messages for a lead without a creation time", async () => {
    const { db, record } = fakeDb(0);
    await linkLeadToUser(
      db,
      { id: 7, artistId: "artist_1", conversationId: 101, createdAt: null },
      "user_1"
    );
    expect(record.updates.some(u => u.table === schema.messages)).toBe(false);
  });

  it("moves no messages without the lead's conversation or artist", async () => {
    const { db, record } = fakeDb(0);
    await linkLeadToUser(
      db,
      {
        id: 7,
        artistId: "artist_1",
        conversationId: null,
        createdAt: "2026-12-19 03:04:05",
      },
      "user_1"
    );
    await linkLeadToUser(
      db,
      { id: 8, conversationId: 101, createdAt: "2026-12-19 03:04:05" },
      "user_1"
    );
    expect(record.updates.some(u => u.table === schema.messages)).toBe(false);
  });

  it("skips a conversation or consultation the lead does not have", async () => {
    const { db, record } = fakeDb(0);
    await linkLeadToUser(db, { id: 7, conversationId: null }, "user_1");
    expect(record.updates.map(u => u.table)).toEqual([schema.leads]);
  });
});

describe("lockClaimLinks", () => {
  it("locks every link to the address, in lower case and in id order", async () => {
    const calls: string[] = [];
    let where: unknown;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          expect(table).toBe(schema.leadClaimLinks);
          return {
            where: (condition: unknown) => {
              where = condition;
              return {
                orderBy: () => ({
                  for: async (mode: string) => {
                    calls.push(mode);
                    return [];
                  },
                }),
              };
            },
          };
        },
      }),
    };
    await lockClaimLinks(db as never, " Sam@Example.com ");
    expect(calls).toEqual(["update"]);
    const { params } = new MySqlDialect().sqlToQuery(where as never);
    expect(params).toEqual(["sam@example.com"]);
  });
});

describe("claimLinksBefore", () => {
  it("counts the address's earlier rows from the 24 hours before this row, by id", async () => {
    let where: unknown;
    const db = {
      select: () => ({
        from: () => ({
          where: async (condition: unknown) => {
            where = condition;
            return [{ n: "2" }];
          },
        }),
      }),
    };
    await expect(
      claimLinksBefore(db as never, {
        id: 44,
        email: "sam@example.com",
        createdAt: "2026-12-19 09:00:00",
      })
    ).resolves.toBe(2);
    const { sql, params } = new MySqlDialect().sqlToQuery(where as never);
    expect(sql).toContain("`lead_claim_links`.`id` < ?");
    expect(params).toEqual(["sam@example.com", 44, "2026-12-18 09:00:00"]);
  });
});

describe("retryClaimOnDeadlock", () => {
  const deadlock = () =>
    Object.assign(new Error("Deadlock found"), { code: "ER_LOCK_DEADLOCK" });

  it("runs the whole transaction once more when it was a deadlock victim", async () => {
    const work = vi
      .fn()
      .mockRejectedValueOnce(new Error("query failed", { cause: deadlock() }))
      .mockResolvedValueOnce("linked");
    await expect(retryClaimOnDeadlock(work)).resolves.toBe("linked");
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("answers a second deadlock calmly, and passes other errors through untouched", async () => {
    const twice = vi.fn().mockRejectedValue(deadlock());
    await expect(retryClaimOnDeadlock(twice)).rejects.toMatchObject({
      code: "CONFLICT",
      message: CLAIM_BUSY,
    });
    expect(twice).toHaveBeenCalledTimes(2);
    const refused = new Error("refused");
    const once = vi.fn().mockRejectedValue(refused);
    await expect(retryClaimOnDeadlock(once)).rejects.toBe(refused);
    expect(once).toHaveBeenCalledTimes(1);
  });
});
