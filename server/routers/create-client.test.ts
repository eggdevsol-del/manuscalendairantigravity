// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "../services/whereTestKit";
import { importedEmailNoteId } from "../services/dataImport";

const m = vi.hoisted(() => ({
  fake: null as unknown as FakeDatabase,
  /** Who each artist really works with (getClientRelationships). */
  related: {} as Record<string, string[]>,
}));
vi.mock("../services/core", () => ({
  getDb: async () => m.fake.db,
  withDatabaseTransaction: (work: (db: unknown) => Promise<unknown>) =>
    m.fake.transaction(work),
}));
vi.mock("../services/safety", () => ({ messagingBlocked: async () => false }));
vi.mock("../services/pushService", () => ({
  hasActiveSubscription: async () => false,
}));
vi.mock("../services/userService", () => ({
  getClientRelationships: vi.fn(
    async (_db: unknown, artistId: string, ids: string[]) => ({
      related: new Set(
        ids.filter(id => (m.related[artistId] ?? []).includes(id))
      ),
      unclaimed: new Set(),
    })
  ),
  shareStudio: async () => false,
}));
vi.mock("../db", () => ({}));

import { conversationsRouter } from "./conversations";
import { getClientRelationships } from "../services/userService";

const caller = (id = "artist", role = "artist") =>
  conversationsRouter.createCaller({
    user: { id, role },
    req: {},
    res: {},
  } as any);

const person = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  email: null,
  phone: null,
  role: "client",
  password: null,
  clerkId: null,
  googleSub: null,
  loginMethod: null,
  createdAt: "2026-12-01 00:00:00",
  ...over,
});

function world(tables: Record<string, Record<string, unknown>[]> = {}) {
  m.fake = fakeDatabase(
    {
      users: [
        person("artist", { role: "artist" }),
        person("other-artist", { role: "artist" }),
        person("mia", { name: "Mia Wong", phone: "0412 345 678" }),
        person("quiet", { name: "Quiet Jones", phone: "0499 000 111" }),
        person("outsider", {
          name: "Outside Person",
          email: "outside@example.com",
          phone: "0400 111 222",
        }),
        person("colleague", { name: "Theo Grant", role: "artist" }),
      ],
      conversations: [
        { id: 1, artistId: "artist", clientId: "mia" },
        { id: 2, artistId: "artist", clientId: "quiet" },
        { id: 3, artistId: "other-artist", clientId: "outsider" },
        { id: 4, artistId: "artist", clientId: "colleague" },
      ],
      client_notes: [],
      ...tables,
    },
    schema
  );
}
const users = () => m.fake.tables.users;
const userOf = (id: string) => users().find(u => u.id === id);
const notes = () => m.fake.tables.client_notes ?? [];

beforeEach(() => {
  m.related = { artist: ["mia"] };
  world();
});

describe("conversations.createClient input", () => {
  it.each(["", "   ", "\n\t"])("refuses a blank name (%j)", async name => {
    await expect(caller().createClient({ name })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(users()).toHaveLength(6);
  });

  it("refuses a name over 120 characters and an email that is not one", async () => {
    await expect(
      caller().createClient({ name: "x".repeat(121) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().createClient({ name: "Ana", email: "not-an-email" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().createClient({ name: "Ana", phone: "0".repeat(21) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("trims the name, lower-cases the email and treats empty contact details as none", async () => {
    const made = await caller().createClient({
      name: "  Ana Lee ",
      email: "  Ana@Example.COM ",
      phone: " 0411 222 333 ",
    });
    expect(userOf(made.clientId!)).toMatchObject({
      name: "Ana Lee",
      email: "ana@example.com",
      phone: "0411 222 333",
      role: "client",
    });
    const blank = await caller().createClient({
      name: "Bo",
      email: "",
      phone: "  ",
    });
    expect(userOf(blank.clientId!)).toMatchObject({ email: null, phone: null });
  });

  it("is for artists only", async () => {
    await expect(
      caller("mia", "client").createClient({ name: "Someone" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("an email that already belongs to someone", () => {
  it("makes a record without the email, keeps it in a note, and answers as for a new email", async () => {
    const taken = await caller().createClient({
      name: "Pat Smith",
      email: "OUTSIDE@example.com",
    });
    const fresh = await caller().createClient({
      name: "Sam Smith",
      email: "fresh@example.com",
    });
    // the record a sign-in could find stays the outside account's alone
    expect(userOf(taken.clientId!)).toMatchObject({
      name: "Pat Smith",
      email: null,
    });
    expect(userOf(fresh.clientId!)).toMatchObject({
      email: "fresh@example.com",
    });
    expect(notes()).toEqual([
      expect.objectContaining({
        id: importedEmailNoteId("artist", "outside@example.com"),
        artistId: "artist",
        clientId: taken.clientId,
        note: "Email: outside@example.com",
      }),
    ]);
    // nothing in the answer says an account held the address
    const shape = (row: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          key === "id" || key === "clientId" ? typeof value : value,
        ])
      );
    expect(shape(taken)).toEqual(shape(fresh));
    expect(taken.clientId).not.toBe("outsider");
    expect(m.fake.tables.conversations.at(-2)).toMatchObject({
      artistId: "artist",
      clientId: taken.clientId,
    });
  });

  it("reuses an account that is already this artist's client", async () => {
    world({
      users: [
        person("artist", { role: "artist" }),
        person("mia", { name: "Mia Wong", email: "mia@example.com" }),
      ],
      conversations: [{ id: 1, artistId: "artist", clientId: "mia" }],
    });
    const answer = await caller().createClient({
      name: "Mia",
      email: "mia@example.com",
    });
    expect(answer).toMatchObject({ id: 1, clientId: "mia" });
    expect(users()).toHaveLength(2);
  });

  it("gives a deliberate twin its own kept-email note", async () => {
    await caller().createClient({ name: "Pat", email: "outside@example.com" });
    await caller().createClient({
      name: "Pat",
      email: "outside@example.com",
      checkDuplicates: true,
      allowDuplicate: true,
    });
    expect(notes()).toHaveLength(2);
    expect(new Set(notes().map(n => n.clientId)).size).toBe(2);
    expect(notes().every(n => n.note === "Email: outside@example.com")).toBe(
      true
    );
  });
});

describe("the duplicate check", () => {
  const check = (input: Record<string, unknown>) =>
    caller().createClient({ checkDuplicates: true, ...input } as any);

  it("finds the same name among the artist's own people and creates nothing", async () => {
    const answer = await check({ name: "  mia   WONG " });
    expect(answer).toEqual({
      duplicateOf: { clientId: "mia", name: "Mia Wong", conversationId: 1 },
    });
    expect(users()).toHaveLength(6);
    expect(m.fake.tables.conversations).toHaveLength(4);
    // and takes the artist's lock first
    expect(m.fake.locks).toContain("users:update");
  });

  it("finds someone who is only a conversation row by name, which the artist already sees", async () => {
    expect(await check({ name: "Quiet Jones" })).toMatchObject({
      duplicateOf: { clientId: "quiet" },
    });
  });

  it("never matches an account outside the artist's list, by name, phone or email", async () => {
    for (const input of [
      { name: "Outside Person" },
      { name: "Someone", phone: "0400111222" },
      { name: "Someone Else", email: "outside@example.com" },
    ]) {
      const answer = await check(input);
      expect(answer.duplicateOf).toBeUndefined();
      expect(answer.clientId).toMatch(/^client_/);
    }
  });

  it("does not count a studio colleague in the artist's conversations", async () => {
    const answer = await check({ name: "Theo Grant" });
    expect(answer.duplicateOf).toBeUndefined();
  });

  it("matches a phone only for someone the artist really works with", async () => {
    // Mia is related; the number is written another way
    expect(await check({ name: "M", phone: "+61412345678" })).toMatchObject({
      duplicateOf: { clientId: "mia", conversationId: 1 },
    });
    // Quiet is only a conversation row: their number is never confirmed
    const answer = await check({ name: "Q", phone: "0499 000 111" });
    expect(answer.duplicateOf).toBeUndefined();
    expect(answer.clientId).toMatch(/^client_/);
  });

  it("asks about relationships only for people with the typed number, under the lock", async () => {
    const asked = vi.mocked(getClientRelationships);
    // the email lookup asks too, with nobody when no email was typed
    const lookups = () =>
      asked.mock.calls.map(call => call[2]).filter(ids => ids.length > 0);
    asked.mockClear();
    await check({ name: "M", phone: "+61412345678" });
    expect(lookups()).toEqual([["mia"]]);
    // nobody else has the number, or the name already matched: no lookup at all
    asked.mockClear();
    await check({ name: "Nobody Here", phone: "0455 555 555" });
    await check({ name: "Mia Wong", phone: "0412 345 678" });
    expect(lookups()).toEqual([]);
  });

  it("matches the email of the artist's own client, and a kept-email note of theirs", async () => {
    world({
      users: [
        person("artist", { role: "artist" }),
        person("mia", { name: "Mia Wong", email: "mia@example.com" }),
        person("client_kept", { name: "Kept Person" }),
      ],
      conversations: [
        { id: 1, artistId: "artist", clientId: "mia" },
        { id: 2, artistId: "artist", clientId: "client_kept" },
      ],
      client_notes: [
        {
          id: importedEmailNoteId("artist", "kept@example.com"),
          artistId: "artist",
          clientId: "client_kept",
          note: "Email: kept@example.com",
        },
      ],
    });
    expect(
      await check({ name: "Different", email: "MIA@example.com" })
    ).toMatchObject({ duplicateOf: { clientId: "mia" } });
    expect(
      await check({ name: "Different", email: "kept@example.com" })
    ).toMatchObject({ duplicateOf: { clientId: "client_kept" } });
  });

  it("creates the twin when the artist asks for it", async () => {
    const answer = await check({ name: "Mia Wong", allowDuplicate: true });
    expect(answer.duplicateOf).toBeUndefined();
    expect(answer.clientId).toMatch(/^client_/);
    expect(userOf(answer.clientId!)).toMatchObject({ name: "Mia Wong" });
  });

  it("lets only one of two quick taps make the person", async () => {
    const [a, b] = await Promise.all([
      check({ name: "Rin Tan" }),
      check({ name: "Rin Tan" }),
    ]);
    const made = [a, b].filter(r => r.clientId);
    const twins = [a, b].filter(r => r.duplicateOf);
    expect(made).toHaveLength(1);
    expect(twins).toHaveLength(1);
    expect(twins[0].duplicateOf).toMatchObject({
      clientId: made[0].clientId,
      name: "Rin Tan",
    });
    expect(users().filter(u => u.name === "Rin Tan")).toHaveLength(1);
  });
});

describe("a call without checkDuplicates (the older screens)", () => {
  it("adds the same name again, as it always has", async () => {
    const answer = await caller().createClient({ name: "Mia Wong" });
    expect(answer.duplicateOf).toBeUndefined();
    expect(answer).toMatchObject({ artistId: "artist" });
    expect(answer.clientId).toMatch(/^client_/);
    expect(Object.keys(answer)).not.toContain("duplicateOf");
    expect(users().filter(u => u.name === "Mia Wong")).toHaveLength(2);
  });
});
