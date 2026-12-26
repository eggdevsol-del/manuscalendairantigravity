// @vitest-environment node
/**
 * auth.claimLeadByEmailLink, auth.resendClaimLink and the claimLead changes, against a small
 * in-memory database whose FOR UPDATE really waits for the other transaction, so the races are real.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";

type Row = Record<string, any>;
const store = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  signedIn: [] as string[],
  /** row key -> the transaction holding its lock, and who waits for it */
  locks: new Map<string, { owner: number; queue: (() => void)[] }>(),
  /** set to pause a transaction just after it takes its locks */
  pauseAfterLock: null as null | Promise<void>,
  nextTx: 1,
  /** Every read, in order: which transaction (0 is the pool), which table, locked or plain. */
  reads: [] as { tx: number; table: string; lock: boolean }[],
  /** Accounts made through createUser. */
  created: 0,
  /** Runs once, just after the next account lookup by email has answered. */
  afterUserLookup: null as null | (() => void),
}));

/** Evaluates the where clauses these procedures send: `col` = ?, > ?, is null, in (...), joined by and. */
function matcher(condition: unknown) {
  if (!condition) return () => true;
  const { sql, params } = new MySqlDialect().sqlToQuery(condition as any);
  const terms = sql.replace(/[()]/g, "").split(" and ");
  let p = 0;
  const tests = terms.map(term => {
    // the column is the last quoted name: `table`.`column`
    const column = [...term.matchAll(/`(\w+)`/g)].at(-1)![1];
    if (/ is null$/.test(term)) return (r: Row) => r[column] == null;
    if (/ in /.test(term)) {
      const n = (term.match(/\?/g) || []).length;
      const values = params.slice(p, (p += n));
      return (r: Row) => values.includes(r[column]);
    }
    const value = params[p++];
    if (/ > \?$/.test(term))
      return (r: Row) => String(r[column]) > String(value);
    return (r: Row) =>
      typeof r[column] === "string" && typeof value === "string"
        ? r[column].toLowerCase() === value.toLowerCase()
        : r[column] === value;
  });
  return (r: Row) => tests.every(t => t(r));
}

async function lock(tx: number, keys: string[]) {
  for (const key of keys) {
    for (;;) {
      const held = store.locks.get(key);
      if (!held) {
        store.locks.set(key, { owner: tx, queue: [] });
        break;
      }
      if (held.owner === tx) break;
      await new Promise<void>(resolve => held.queue.push(resolve));
    }
  }
}
function release(tx: number) {
  for (const [key, held] of [...store.locks])
    if (held.owner === tx) {
      store.locks.delete(key);
      held.queue.forEach(wake => wake());
    }
}

function makeDb(tx: number, undo: (() => void)[]) {
  const rows = (table: unknown) =>
    (store.tables[getTableName(table as any)] ||= []);
  return {
    select: (columns?: Record<string, unknown>) => ({
      from: (table: unknown) => ({
        where: (condition: unknown) => {
          const plain = () => {
            store.reads.push({
              tx,
              table: getTableName(table as any),
              lock: false,
            });
            return read();
          };
          const read = () => {
            const found = rows(table).filter(matcher(condition));
            if (columns && "n" in columns) return [{ n: found.length }];
            return found.map(r => ({ ...r }));
          };
          const locked = async () => {
            const name = getTableName(table as any);
            store.reads.push({ tx, table: name, lock: true });
            await lock(
              tx,
              rows(table)
                .filter(matcher(condition))
                .map(r => `${name}:${r.id}`)
                .sort()
            );
            if (store.pauseAfterLock) await store.pauseAfterLock;
            return read();
          };
          // run only when awaited, so a read that goes on to .for() is not also logged as plain
          const lazy = <T>(run: () => T) => ({
            then: (
              done: (value: T) => unknown,
              fail: (e: unknown) => unknown
            ) => Promise.resolve().then(run).then(done, fail),
          });
          return {
            ...lazy(plain),
            limit: (n: number) => ({
              ...lazy(() => plain().slice(0, n)),
              for: async () => (await locked()).slice(0, n),
            }),
            orderBy: () => ({ for: locked }),
            for: locked,
          };
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: async (value: Row) => {
        const list = rows(table);
        const id = value.id ?? list.length + 1;
        const row = { ...value, id };
        list.push(row);
        undo.push(() => list.splice(list.indexOf(row), 1));
        return [{ insertId: id }];
      },
    }),
    update: (table: unknown) => ({
      set: (set: Row) => ({
        where: async (condition: unknown) => {
          const hit = rows(table).filter(matcher(condition));
          for (const row of hit) {
            const before = { ...row };
            Object.assign(row, set);
            undo.push(() => Object.assign(row, before));
          }
          return [{ affectedRows: hit.length }];
        },
      }),
    }),
    query: {
      leads: {
        findFirst: async ({ where }: { where: unknown }) =>
          rows((await import("../../drizzle/schema")).leads).find(
            matcher(where)
          ),
      },
    },
  };
}

vi.mock("../services/core", () => ({
  // outside a transaction: the pool, which reads without locks
  getDb: async () => makeDb(0, []),
  withDatabaseTransaction: async (work: (db: unknown) => Promise<unknown>) => {
    const tx = store.nextTx++;
    const undo: (() => void)[] = [];
    try {
      return await work(makeDb(tx, undo));
    } catch (error) {
      // a refused transaction leaves nothing behind, as a rollback does
      undo.reverse().forEach(step => step());
      throw error;
    } finally {
      release(tx);
    }
  },
}));
vi.mock("../db", () => ({
  getDb: async () => makeDb(0, []),
  getUserByEmail: async (email: string) => {
    const found = (store.tables.users || []).find(
      u => u.email?.toLowerCase() === email.toLowerCase()
    );
    const after = store.afterUserLookup;
    store.afterUserLookup = null;
    after?.();
    return found && { ...found };
  },
  createUser: async (user: Row) => {
    store.created++;
    (store.tables.users ||= []).push({ ...user });
    return { ...user };
  },
  updateUserLastSignedIn: async (id: string) => {
    store.signedIn.push(id);
  },
  getUserById: async () => undefined,
  updateUserPassword: async () => undefined,
  createConversation: async () => undefined,
}));

import { authRouter, CLAIM_LEAD_REFUSED } from "./auth-router";
import { getAuthSecret } from "./auth-secret";
import { hashPassword, verifyToken } from "./auth-new";
import { claimToken } from "../services/leadClaim";

const GONE =
  "This link has expired or was already used. Sign in, or ask for a new link.";
const caller = authRouter.createCaller({ user: null, req: {}, res: {} } as any);
const nonce = (n: number) => String(n).repeat(64).slice(0, 64);
const later = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
  .toISOString()
  .slice(0, 19)
  .replace("T", " ");
const link = (id: number, over: Row = {}) => ({
  id,
  leadId: 7,
  email: "sam@example.com",
  nonce: nonce(id),
  expiresAt: later,
  usedAt: null,
  usedByUserId: null,
  createdAt: "2026-12-19 00:00:00",
  ...over,
});
const lead = (id: number, over: Row = {}) => ({
  id,
  artistId: "artist-a",
  clientId: null,
  clientEmail: "sam@example.com",
  clientName: "Sam Lee",
  clientFirstName: "Sam",
  clientLastName: "Lee",
  clientPhone: "0400000000",
  clientBirthdate: "1990-01-01",
  clientGender: "female",
  conversationId: 100 + id,
  consultationId: 200 + id,
  ...over,
});
const tokenFor = (id: number) => claimToken(id, nonce(id));
const table = (name: string) => store.tables[name] || [];

beforeEach(() => {
  vi.stubEnv("RESEND_API_KEY", "re_fixture");
  vi.stubEnv("EMAIL_FROM", "Tattoi <hello@tattoi.test>");
  store.tables = {
    lead_claim_links: [link(41)],
    leads: [lead(7)],
    users: [],
    conversations: [{ id: 107, clientId: null }],
    consultations: [{ id: 207, clientId: null }],
    notification_outbox: [],
  };
  store.signedIn = [];
  store.reads = [];
  store.created = 0;
  store.afterUserLookup = null;
  store.locks.clear();
  store.pauseAfterLock = null;
});

describe("claimLeadByEmailLink", () => {
  it("makes a passwordless client from the request and links the lead, conversation and consultation", async () => {
    const result = await caller.claimLeadByEmailLink({ token: tokenFor(41) });
    expect(result.isNewUser).toBe(true);
    expect(result.conversationId).toBe(107);
    const [user] = table("users");
    expect(user).toMatchObject({
      email: "sam@example.com",
      password: null,
      role: "client",
      loginMethod: "email_link",
      name: "Sam Lee",
      phone: "0400000000",
      birthday: "1990-01-01",
      gender: "female",
    });
    expect(result.user).toEqual({
      id: user.id,
      email: "sam@example.com",
      name: "Sam Lee",
      role: "client",
      hasCompletedOnboarding: 0,
    });
    expect(result.user).not.toHaveProperty("password");
    expect(verifyToken(result.token)?.userId).toBe(user.id);
    expect(table("leads")[0].clientId).toBe(user.id);
    expect(table("conversations")[0].clientId).toBe(user.id);
    expect(table("consultations")[0].clientId).toBe(user.id);
    expect(table("lead_claim_links")[0]).toMatchObject({
      usedByUserId: user.id,
      usedAt: expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/),
    });
    expect(store.signedIn).toEqual([user.id]);
  });

  it("signs in an existing client and links the request to them", async () => {
    store.tables.users = [
      {
        id: "user_sam",
        email: "Sam@Example.com",
        name: "Sam",
        role: "client",
        password: "hash",
        hasCompletedOnboarding: 1,
      },
    ];
    const result = await caller.claimLeadByEmailLink({ token: tokenFor(41) });
    expect(result.isNewUser).toBe(false);
    expect(result.user.id).toBe("user_sam");
    expect(result.user).not.toHaveProperty("password");
    expect(table("users")).toHaveLength(1);
    expect(table("leads")[0].clientId).toBe("user_sam");
    expect(table("conversations")[0].clientId).toBe("user_sam");
    expect(store.signedIn).toEqual(["user_sam"]);
  });

  it("refuses an artist's email in its own words and changes nothing", async () => {
    store.tables.users = [
      { id: "artist_sam", email: "sam@example.com", role: "artist" },
    ];
    await expect(
      caller.claimLeadByEmailLink({ token: tokenFor(41) })
    ).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      message:
        "This email belongs to a studio account. Sign in there, or send your request from another email.",
    });
    expect(table("leads")[0].clientId).toBeNull();
    expect(table("lead_claim_links")[0].usedAt).toBeNull();
    expect(store.signedIn).toEqual([]);
  });

  it("gives CONFLICT for a request already linked to another account", async () => {
    store.tables.leads = [lead(7, { clientId: "user_other" })];
    await expect(
      caller.claimLeadByEmailLink({ token: tokenFor(41) })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(table("users")).toEqual([]);
    expect(table("lead_claim_links")[0].usedAt).toBeNull();
  });

  it("locks the address's links first and the lead next, and reads the account without a lock", async () => {
    store.tables.users = [
      { id: "user_sam", email: "sam@example.com", role: "client" },
    ];
    await caller.claimLeadByEmailLink({ token: tokenFor(41) });
    const inTransaction = store.reads.filter(r => r.tx !== 0);
    // users.email has no index: a locking read there would lock every account, artists included
    expect(inTransaction.filter(r => r.table === "users")).toEqual([
      expect.objectContaining({ lock: false }),
    ]);
    // the address's lock is the first statement, so the plain account read sees what it waited for
    expect(inTransaction.slice(0, 3)).toEqual([
      expect.objectContaining({ table: "lead_claim_links", lock: true }),
      expect.objectContaining({ table: "leads", lock: true }),
      expect.objectContaining({ table: "users", lock: false }),
    ]);
    // the forged-token check ran before the transaction, on the pool
    expect(store.reads[0]).toMatchObject({ tx: 0, table: "lead_claim_links" });
  });

  it("refuses a second use in the one message", async () => {
    await caller.claimLeadByEmailLink({ token: tokenFor(41) });
    await expect(
      caller.claimLeadByEmailLink({ token: tokenFor(41) })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", message: GONE });
    expect(table("users")).toHaveLength(1);
  });

  it("lets only one of two uses at the same moment through, under the row lock", async () => {
    let go!: () => void;
    store.pauseAfterLock = new Promise<void>(resolve => (go = resolve));
    const both = Promise.allSettled([
      caller.claimLeadByEmailLink({ token: tokenFor(41) }),
      caller.claimLeadByEmailLink({ token: tokenFor(41) }),
    ]);
    // both have read the link; the first holds its lock, the second waits for it
    await new Promise(resolve => setTimeout(resolve, 20));
    store.pauseAfterLock = null;
    go();
    const results = await both;
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find(r => r.status === "rejected") as
      | PromiseRejectedResult
      | undefined;
    expect(refused?.reason).toMatchObject({ message: GONE });
    expect(table("users")).toHaveLength(1);
  });

  it("makes one account when two links to one address are opened together", async () => {
    store.tables.leads.push(
      lead(8, { conversationId: 108, consultationId: 208 })
    );
    store.tables.lead_claim_links.push(link(42, { leadId: 8 }));
    const results = await Promise.all([
      caller.claimLeadByEmailLink({ token: tokenFor(41) }),
      caller.claimLeadByEmailLink({ token: tokenFor(42) }),
    ]);
    expect(table("users")).toHaveLength(1);
    const [user] = table("users");
    expect(results.map(r => r.user.id)).toEqual([user.id, user.id]);
    expect(results.filter(r => r.isNewUser)).toHaveLength(1);
    expect(table("leads").map(l => l.clientId)).toEqual([user.id, user.id]);
  });

  it("spends every other unused link to the same request", async () => {
    store.tables.lead_claim_links.push(link(42));
    await caller.claimLeadByEmailLink({ token: tokenFor(41) });
    await expect(
      caller.claimLeadByEmailLink({ token: tokenFor(42) })
    ).rejects.toMatchObject({ message: GONE });
  });

  it("answers a forged, unknown, expired, mismatched or malformed link the same way", async () => {
    store.tables.lead_claim_links.push(
      link(43, { expiresAt: "2020-01-01 00:00:00" }),
      link(44, { email: "someone@else.test" })
    );
    const forged = `41.${tokenFor(42).split(".")[1]}`;
    for (const token of [
      forged,
      tokenFor(99),
      tokenFor(43),
      tokenFor(44),
      "41",
      "",
    ])
      await expect(
        caller.claimLeadByEmailLink({ token })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED", message: GONE });
    await expect(
      caller.claimLeadByEmailLink({ token: "x".repeat(301) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(table("users")).toEqual([]);
    expect(table("leads")[0].clientId).toBeNull();
  });
});

const leadToken = (over: Row = {}) =>
  jwt.sign(
    { leadId: 7, email: "sam@example.com", conversationId: 107, ...over },
    getAuthSecret()
  );

describe("while email is off", () => {
  it("says no link can be sent, and never tells anyone to open one", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    store.tables.lead_claim_links = [];
    await expect(
      caller.resendClaimLink({ leadToken: leadToken() })
    ).rejects.toThrow("We can't send emails right now. Your request is saved.");
    expect(table("lead_claim_links")).toEqual([]);
    await expect(
      caller.claimLead({ leadToken: leadToken(), password: "a-new-password" })
    ).rejects.toThrow("If you have a Tattoi account, sign in with its password.");
  });
});

describe("resendClaimLink", () => {
  it("writes a new link and its email job, and answers sent", async () => {
    store.tables.lead_claim_links = [];
    await expect(
      caller.resendClaimLink({ leadToken: leadToken() })
    ).resolves.toEqual({ sent: true });
    expect(table("lead_claim_links")).toHaveLength(1);
    expect(table("notification_outbox")).toEqual([
      expect.objectContaining({
        eventType: "lead_claim_link",
        payloadJson: JSON.stringify({ claimId: 1 }),
      }),
    ]);
  });

  it("answers the same and writes nothing at 3 links in 24 hours", async () => {
    const recent = new Date(Date.now() - 60 * 60 * 1000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    store.tables.lead_claim_links = [41, 42, 43].map(id =>
      link(id, { createdAt: recent })
    );
    await expect(
      caller.resendClaimLink({ leadToken: leadToken() })
    ).resolves.toEqual({ sent: true });
    expect(table("lead_claim_links")).toHaveLength(3);
    expect(table("notification_outbox")).toEqual([]);
  });

  it("locks the address's links before the lead, the order a claim takes them in", async () => {
    await caller.resendClaimLink({ leadToken: leadToken() });
    expect(store.reads.filter(r => r.lock).map(r => r.table)).toEqual([
      "lead_claim_links",
      "leads",
    ]);
  });

  it("waits for a claim of the same address, then sends nothing for the request it linked", async () => {
    let go!: () => void;
    store.pauseAfterLock = new Promise<void>(resolve => (go = resolve));
    const claim = caller.claimLeadByEmailLink({ token: tokenFor(41) });
    await new Promise(resolve => setTimeout(resolve, 10));
    store.pauseAfterLock = null;
    const resend = caller.resendClaimLink({ leadToken: leadToken() });
    await new Promise(resolve => setTimeout(resolve, 10));
    go();
    await expect(claim).resolves.toMatchObject({ isNewUser: true });
    await expect(resend).resolves.toEqual({ sent: true });
    expect(table("lead_claim_links")).toHaveLength(1);
    expect(table("notification_outbox")).toEqual([]);
  });

  it("sends nothing for a request already followed", async () => {
    store.tables.leads = [lead(7, { clientId: "user_sam" })];
    store.tables.lead_claim_links = [];
    await expect(
      caller.resendClaimLink({ leadToken: leadToken() })
    ).resolves.toEqual({ sent: true });
    expect(table("lead_claim_links")).toEqual([]);
  });

  it("refuses a token that is not this request's", async () => {
    for (const token of [
      "not-a-token",
      leadToken({ email: "other@example.com" }),
      leadToken({ conversationId: 999 }),
    ])
      await expect(
        caller.resendClaimLink({ leadToken: token })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(table("notification_outbox")).toEqual([]);
  });
});

describe("claimLead", () => {
  it("refuses a new email with a password in the same words as a wrong password", async () => {
    let fresh: unknown;
    try {
      await caller.claimLead({
        leadToken: leadToken(),
        password: "a-new-password",
      });
    } catch (error) {
      fresh = error;
    }
    expect(fresh).toMatchObject({
      code: "UNAUTHORIZED",
      message: CLAIM_LEAD_REFUSED,
    });
    expect(table("users")).toEqual([]);
    expect(table("leads")[0].clientId).toBeNull();

    store.tables.users = [
      {
        id: "user_sam",
        email: "sam@example.com",
        role: "client",
        password: await hashPassword("the-right-password"),
      },
    ];
    let wrong: unknown;
    try {
      await caller.claimLead({
        leadToken: leadToken(),
        password: "a-new-password",
      });
    } catch (error) {
      wrong = error;
    }
    expect(wrong).toMatchObject({
      code: "UNAUTHORIZED",
      message: CLAIM_LEAD_REFUSED,
    });
    expect((wrong as Error).message).toBe((fresh as Error).message);
    expect(CLAIM_LEAD_REFUSED).toBe(
      "Your request is saved. Open the link we emailed you, or sign in with your password."
    );
  });

  it("refuses a new email with nothing typed in the same words too", async () => {
    await expect(
      caller.claimLead({ leadToken: leadToken() })
    ).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      message: CLAIM_LEAD_REFUSED,
    });
  });

  it("still links an existing client with their correct password", async () => {
    store.tables.users = [
      {
        id: "user_sam",
        email: "sam@example.com",
        role: "client",
        password: await hashPassword("the-right-password"),
        hasCompletedOnboarding: 1,
      },
    ];
    const result = await caller.claimLead({
      leadToken: leadToken(),
      password: "the-right-password",
    });
    expect(result).toMatchObject({
      isNewUser: false,
      user: { id: "user_sam" },
    });
    expect(table("leads")[0].clientId).toBe("user_sam");
    expect(table("consultations")[0].clientId).toBe("user_sam");
  });

  it("still makes a new client with Google for the same verified email", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: "t" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          email: "sam@example.com",
          email_verified: true,
          name: "Sam G",
        }),
      });
    vi.stubGlobal("fetch", fetch);
    try {
      const result = await caller.claimLead({
        leadToken: leadToken(),
        googleAuthCode: "code",
      });
      expect(result.isNewUser).toBe(true);
      const [user] = table("users");
      expect(user).toMatchObject({ loginMethod: "google", name: "Sam G" });
      expect(user.password).toBeUndefined();
      expect(table("leads")[0].clientId).toBe(user.id);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("answers a failed Google exchange the same whether or not the address has an account", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false }))
    );
    try {
      const fresh = caller.claimLead({
        leadToken: leadToken(),
        googleAuthCode: "x",
      });
      await expect(fresh).rejects.toMatchObject({
        message: "Google sign-in failed. Please try again.",
      });
      store.tables.users = [
        { id: "user_sam", email: "sam@example.com", role: "client" },
      ];
      await expect(
        caller.claimLead({ leadToken: leadToken(), googleAuthCode: "x" })
      ).rejects.toMatchObject({
        message: "Google sign-in failed. Please try again.",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  const google = (beforeProfile?: () => Promise<void> | void) =>
    vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: "t" }),
      })
      .mockImplementationOnce(async () => {
        await beforeProfile?.();
        return {
          ok: true,
          json: async () => ({
            email: "sam@example.com",
            email_verified: true,
            name: "Sam G",
          }),
        };
      });

  it("links under the address's lock and the lead's, and reads the account without a lock", async () => {
    vi.stubGlobal("fetch", google());
    try {
      await caller.claimLead({
        leadToken: leadToken(),
        googleAuthCode: "code",
      });
    } finally {
      vi.unstubAllGlobals();
    }
    const inTransaction = store.reads.filter(r => r.tx !== 0);
    expect(inTransaction.map(r => [r.table, r.lock])).toEqual([
      ["lead_claim_links", true],
      ["leads", true],
    ]);
  });

  it("gives CONFLICT, and makes no account, when the request was linked while Google answered", async () => {
    // the emailed link was opened on another device and linked the request meanwhile
    vi.stubGlobal(
      "fetch",
      google(() => {
        store.tables.leads[0].clientId = "user_other";
      })
    );
    try {
      await expect(
        caller.claimLead({ leadToken: leadToken(), googleAuthCode: "code" })
      ).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(store.created).toBe(0);
    expect(table("users")).toEqual([]);
    expect(table("leads")[0].clientId).toBe("user_other");
  });

  it("makes one account when Google and the emailed link claim the request at the same moment", async () => {
    let answer!: () => void;
    const answered = new Promise<void>(resolve => (answer = resolve));
    vi.stubGlobal(
      "fetch",
      google(() => answered)
    );
    try {
      const viaGoogle = caller.claimLead({
        leadToken: leadToken(),
        googleAuthCode: "code",
      });
      await new Promise(resolve => setTimeout(resolve, 10));
      const viaLink = await caller.claimLeadByEmailLink({
        token: tokenFor(41),
      });
      answer();
      // the account the link made has no password: Google cannot take it over from here
      await expect(viaGoogle).rejects.toMatchObject({
        code: "UNAUTHORIZED",
        message: CLAIM_LEAD_REFUSED,
      });
      expect(table("users")).toHaveLength(1);
      expect(table("leads")[0].clientId).toBe(viaLink.user.id);
      expect(table("conversations")[0].clientId).toBe(viaLink.user.id);
      expect(store.created).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refuses a password checked against an account that changed before the lock", async () => {
    store.tables.users = [
      {
        id: "user_sam",
        email: "sam@example.com",
        role: "client",
        password: await hashPassword("the-right-password"),
      },
    ];
    // once the password was checked, that account went and another with the address took its place
    store.afterUserLookup = () => {
      store.tables.users = [
        {
          id: "user_new",
          email: "sam@example.com",
          role: "client",
          password: "x",
        },
      ];
    };
    await expect(
      caller.claimLead({
        leadToken: leadToken(),
        password: "the-right-password",
      })
    ).rejects.toMatchObject({ message: CLAIM_LEAD_REFUSED });
    expect(table("leads")[0].clientId).toBeNull();
  });

  it("will not move a request already followed from another account", async () => {
    store.tables.leads = [lead(7, { clientId: "user_other" })];
    store.tables.users = [
      {
        id: "user_sam",
        email: "sam@example.com",
        role: "client",
        password: await hashPassword("the-right-password"),
      },
    ];
    await expect(
      caller.claimLead({
        leadToken: leadToken(),
        password: "the-right-password",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(table("leads")[0].clientId).toBe("user_other");
  });
});
