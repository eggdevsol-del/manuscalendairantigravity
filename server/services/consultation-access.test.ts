// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ conversation: {} as any, update: vi.fn() }));
vi.mock("../db", () => ({
  getConsultationsForUser: async () => [
    { id: 1, artistId: "artist", clientId: "client" },
  ],
  getConsultation: async () => ({
    id: 1,
    artistId: "artist",
    clientId: "client",
  }),
  getQuotedSince: async () => new Set<number>(),
  getConsultationPeople: async (ids: string[]) =>
    new Map(
      ids.map(id => [
        id,
        {
          id,
          name: id,
          role: id,
          password: "secret-hash",
          email: "private@example.test",
          signature: "private-signature",
        },
      ])
    ),
  getConversationById: async () => mocks.conversation,
  updateConsultation: mocks.update,
}));
// createConsultation's transaction: the artist's row under its lock, their settings, and the
// client's thread with them, if any.
const tx = vi.hoisted(() => ({
  settings: undefined as any,
  conversation: undefined as any,
  inserts: [] as { table: string; value: any }[],
  locked: 0,
  // the client's history with the artist, as knownToArtist reads it
  history: {} as {
    consultation?: unknown;
    appointment?: unknown;
    plan?: unknown;
    artistMessage?: unknown;
  },
  asked: [] as string[],
  // the client's stored birthday, whether either has blocked the other, and the artist's portfolio
  birthday: "1990-04-02 00:00:00" as string | null,
  // the birthday on the row at the moment of the UPDATE: another request may have stored one after
  // this one read null
  rowBirthday: null as string | null,
  blocked: false,
  // portfolio rows of any artist: only rows the where clause matches come back
  portfolio: [] as {
    artistId: string;
    imageUrl: string | null;
    cdnUrl: string | null;
  }[],
  // each update with its where clause rendered as MySQL
  updates: [] as {
    table: string;
    value: any;
    where?: { sql: string; params: unknown[] };
  }[],
}));
vi.mock("./core", async () => {
  const { getTableName } = await import("drizzle-orm");
  const { MySqlDialect } = await import("drizzle-orm/mysql-core");
  const dialect = new MySqlDialect();
  const render = (cond: any) => {
    const { sql, params } = dialect.sqlToQuery(cond);
    return { sql, params };
  };
  // The value a rendered where compares `column` with (`column` = ?), if it does.
  const equalTo = (
    query: { sql: string; params: unknown[] },
    column: string
  ) => {
    const at = query.sql.indexOf(`${column} = ?`);
    if (at < 0) return undefined;
    return query.params[query.sql.slice(0, at).split("?").length - 1];
  };
  return {
    getDb: async () => null,
    withDatabaseTransaction: async (work: any) =>
      work({
        // The artist's row under its lock; the client's birthday; a block between them; and the
        // artist's portfolio, as checkRequestPhotos reads it.
        select: () => ({
          from: (table: any) => {
            const name = getTableName(table);
            const rows = (query: { sql: string; params: unknown[] }) => {
              if (name === "users") return [{ birthday: tx.birthday }];
              if (name === "user_blocks")
                return tx.blocked ? [{ blockerId: "artist" }] : [];
              if (name !== "portfolios") return [];
              // only the artist the query names, and only the URLs it asks for
              const artistId = equalTo(query, "`portfolios`.`artistId`");
              return tx.portfolio
                .filter(
                  row =>
                    row.artistId === artistId &&
                    [row.imageUrl, row.cdnUrl].some(
                      url => url && query.params.includes(url)
                    )
                )
                .map(({ imageUrl, cdnUrl }) => ({ imageUrl, cdnUrl }));
            };
            return {
              where: (cond: any) =>
                Object.assign(
                  Promise.resolve().then(() => rows(render(cond))),
                  {
                    limit: () =>
                      Object.assign(
                        Promise.resolve().then(() => rows(render(cond))),
                        {
                          for: async () => {
                            tx.locked++;
                            return [{ id: "artist", role: "artist" }];
                          },
                        }
                      ),
                  }
                ),
            };
          },
        }),
        query: {
          artistSettings: { findFirst: async () => tx.settings },
          conversations: { findFirst: async () => tx.conversation },
          messages: {
            findFirst: async () => {
              tx.asked.push("messages");
              return tx.history.artistMessage;
            },
          },
          consultations: {
            findFirst: async () => {
              tx.asked.push("consultations");
              return tx.history.consultation;
            },
          },
          appointments: {
            findFirst: async () => {
              tx.asked.push("appointments");
              return tx.history.appointment;
            },
          },
          sessionPlans: {
            findFirst: async () => {
              tx.asked.push("sessionPlans");
              return tx.history.plan;
            },
          },
        },
        insert: (table: any) => ({
          values: async (value: any) => {
            tx.inserts.push({ table: getTableName(table), value });
            return [{ insertId: tx.inserts.length }];
          },
        }),
        update: (table: any) => ({
          set: (value: any) => ({
            where: async (cond: any) => {
              const name = getTableName(table);
              const where = render(cond);
              tx.updates.push({ table: name, value, where });
              // as MySQL would: the row changes only when the where still holds
              if (
                name === "users" &&
                "birthday" in value &&
                equalTo(where, "`users`.`id`") === "client" &&
                (!where.sql.includes("`users`.`birthday` is null") ||
                  tx.rowBirthday === null)
              )
                tx.rowBirthday = value.birthday;
            },
          }),
        }),
      }),
  };
});
import { MESSAGING_BLOCKED } from "../../shared/safety";
import { consultationsRouter } from "../routers/consultations";
import { createConsultation } from "./consultationService";
const caller = () =>
  consultationsRouter.createCaller({
    user: { id: "artist", role: "artist" },
    req: {},
    res: {},
  } as any);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.conversation = { id: 3, artistId: "artist", clientId: "client" };
});
describe("consultation data boundaries", () => {
  it("returns only public participant fields", async () => {
    const result = await caller().list();
    for (const person of [result[0].artist, result[0].client]) {
      expect(person).not.toHaveProperty("password");
      expect(person).not.toHaveProperty("signature");
      expect(person).not.toHaveProperty("email");
    }
  });
  it("cannot attach an unrelated conversation", async () => {
    mocks.conversation.clientId = "another-client";
    await expect(
      caller().update({ id: 1, conversationId: 3 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("allows the consultation’s own conversation", async () => {
    await caller().update({ id: 1, conversationId: 3 });
    expect(mocks.update).toHaveBeenCalledWith(1, { conversationId: 3 });
  });
});

describe("a booking request to a paused artist", () => {
  const request = {
    artistId: "artist",
    clientId: "client",
    subject: "Booking request from Sam",
    description: "A small fern",
  };
  beforeEach(() => {
    tx.inserts = [];
    tx.locked = 0;
    tx.conversation = undefined;
    tx.settings = { userId: "artist", funnelEnabled: 0 };
    tx.history = {};
    tx.asked = [];
  });

  it("is refused for someone new to the artist, under the artist's lock, writing nothing", async () => {
    for (const settings of [
      { userId: "artist", funnelEnabled: 0 },
      { userId: "artist", funnelEnabled: null },
      undefined,
    ]) {
      tx.settings = settings;
      await expect(createConsultation(request)).rejects.toMatchObject({
        code: "CONFLICT",
        message: "This artist isn't taking new requests right now.",
      });
    }
    expect(tx.locked).toBe(3);
    expect(tx.inserts).toEqual([]);
  });

  it("is refused for a stranger who only opened an empty thread first", async () => {
    // conversations.getOrCreate lets any client open a thread with any artist, paused or not
    tx.conversation = { id: 7, artistId: "artist", clientId: "client" };
    await expect(createConsultation(request)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This artist isn't taking new requests right now.",
    });
    expect(tx.asked).toEqual([
      "consultations",
      "appointments",
      "sessionPlans",
      "messages",
    ]);
    expect(tx.inserts).toEqual([]);
  });

  it("is taken from a client with real history with the artist", async () => {
    tx.conversation = { id: 7, artistId: "artist", clientId: "client" };
    for (const history of [
      { consultation: { id: 2 } },
      { appointment: { id: 3 } },
      { plan: { id: 4 } },
      { artistMessage: { id: 5 } },
    ]) {
      tx.history = history;
      tx.inserts = [];
      const saved = await createConsultation(request);
      expect(saved).toMatchObject({ conversationId: 7 });
      expect(tx.inserts.map(i => i.table)).toEqual([
        "consultations",
        "messages",
        "notification_outbox",
      ]);
    }
  });

  it("is taken from a client with a past sitting even without a thread", async () => {
    tx.history = { appointment: { id: 3 } };
    const saved = await createConsultation(request);
    expect(saved.conversationId).toBe(1);
    expect(tx.inserts.map(i => i.table)[0]).toBe("conversations");
  });

  it("is taken from anyone while the booking page is on", async () => {
    tx.settings = { userId: "artist", funnelEnabled: 1 };
    const saved = await createConsultation(request);
    // history is read only while the page is paused
    expect(tx.asked).toEqual([]);
    expect(saved.conversationId).toBe(1);
    expect(tx.inserts[0]).toMatchObject({
      table: "conversations",
      value: { artistId: "artist", clientId: "client" },
    });
  });
});

describe("a signed-in booking request", () => {
  const request = {
    artistId: "artist",
    clientId: "client",
    subject: "Booking request from Sam",
    description: "A small fern",
  };
  const media = (n: number) => `https://media.example.test/requests/${n}.jpg`;
  beforeEach(() => {
    vi.stubEnv("R2_PUBLIC_URL", "https://media.example.test");
    tx.inserts = [];
    tx.updates = [];
    tx.locked = 0;
    tx.conversation = undefined;
    tx.settings = {
      userId: "artist",
      funnelEnabled: 1,
      timeZone: "Australia/Brisbane",
    };
    tx.history = {};
    tx.asked = [];
    tx.birthday = "1990-04-02 00:00:00";
    tx.rowBirthday = null;
    tx.blocked = false;
    tx.portfolio = [];
  });

  it("is refused under 18 on the artist's date, the eve of the birthday included", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // 11 pm on 14 June in Brisbane: the 18th birthday is tomorrow there
      vi.setSystemTime(new Date("2026-06-14T13:00:00Z"));
      tx.birthday = null;
      await expect(
        createConsultation({ ...request, birthdate: "2008-06-15" })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: "You must be 18 or over to request a tattoo booking.",
      });
      // a stored birthday is read on the same date
      tx.birthday = "2008-06-15 00:00:00";
      await expect(createConsultation(request)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(tx.inserts).toEqual([]);
      expect(tx.updates).toEqual([]);
      // an hour later it is the birthday in Brisbane, though not yet in UTC
      vi.setSystemTime(new Date("2026-06-14T14:00:00Z"));
      await expect(createConsultation(request)).resolves.toMatchObject({
        conversationId: 1,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("is refused with no birthday on the account and none typed", async () => {
    tx.birthday = null;
    await expect(createConsultation(request)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Add your date of birth to send a request.",
    });
    expect(tx.inserts).toEqual([]);
    expect(tx.updates).toEqual([]);
  });

  it("keeps a typed adult date of birth only on an account that had none", async () => {
    tx.birthday = null;
    await createConsultation({ ...request, birthdate: "1999-12-31" });
    const [saved] = tx.updates.filter(u => u.table === "users");
    expect(saved.value).toEqual({ birthday: "1999-12-31 00:00:00" });
    // only this client's row, and only while it still has no birthday
    expect(saved.where?.sql).toContain("`users`.`birthday` is null");
    expect(saved.where?.params).toEqual(["client"]);
    expect(tx.rowBirthday).toBe("1999-12-31 00:00:00");

    tx.updates = [];
    tx.birthday = "1990-04-02 00:00:00";
    // a typed date never replaces the stored one, and the stored one decides
    await createConsultation({ ...request, birthdate: "2015-01-01" });
    expect(tx.updates.filter(u => u.table === "users")).toEqual([]);
  });

  it("never overwrites a birthday another request stored after this one read none", async () => {
    // Two first requests to two artists hold two different artist locks, so both can read null.
    tx.birthday = null;
    tx.rowBirthday = "1985-03-03 00:00:00";
    await createConsultation({ ...request, birthdate: "1999-12-31" });
    expect(tx.rowBirthday).toBe("1985-03-03 00:00:00");
  });

  it("is refused between a blocked pair, writing no message or outbox row", async () => {
    tx.blocked = true;
    tx.birthday = null;
    await expect(
      createConsultation({ ...request, birthdate: "1999-12-31" })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: MESSAGING_BLOCKED,
    });
    expect(tx.locked).toBe(1);
    expect(tx.inserts).toEqual([]);
    expect(tx.updates).toEqual([]);
  });

  it("refuses 11 photos, and a photo from a foreign host", async () => {
    await expect(
      createConsultation({
        ...request,
        referenceUrls: [1, 2, 3, 4, 5, 6].map(media),
        placementUrls: [7, 8, 9, 10, 11].map(media),
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Add up to 10 photos from your device or this artist's work.",
    });
    await expect(
      createConsultation({
        ...request,
        referenceUrls: ["https://media.example.test.evil.com/requests/1.jpg"],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // another artist's work is not this artist's
    const theirs = "https://cdn.example.test/other-artist/1.jpg";
    tx.portfolio = [
      { artistId: "other-artist", imageUrl: theirs, cdnUrl: null },
    ];
    await expect(
      createConsultation({ ...request, referenceUrls: [theirs] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(tx.inserts).toEqual([]);
  });

  it("sends the photos as the client's own grids, after the request, not in its text", async () => {
    const own = "https://cdn.example.test/artist/fern.jpg";
    tx.portfolio = [{ artistId: "artist", imageUrl: own, cdnUrl: null }];
    await createConsultation({
      ...request,
      referenceUrls: [own, media(1), media(1)],
      placementUrls: [media(2)],
    });
    expect(tx.inserts.map(i => i.table)).toEqual([
      "conversations",
      "consultations",
      "messages",
      "messages",
      "messages",
      "notification_outbox",
    ]);
    const [requestMessage, references, placements] = tx.inserts
      .filter(i => i.table === "messages")
      .map(i => i.value);
    expect(requestMessage).toMatchObject({
      senderId: "client",
      messageType: "text",
      content: "Booking request from Sam\n\nA small fern",
    });
    expect(references).toMatchObject({
      senderId: "client",
      messageType: "system",
    });
    expect(JSON.parse(references.content)).toEqual({
      type: "reference_grid",
      images: [own, media(1)],
      label: "Reference Images",
    });
    expect(placements).toMatchObject({
      senderId: "client",
      messageType: "system",
    });
    expect(JSON.parse(placements.content)).toEqual({
      type: "placement_grid",
      images: [media(2)],
      label: "Placement Photos",
    });
  });

  it("still gives older screens that send only references a reference grid", async () => {
    await createConsultation({ ...request, referenceUrls: [media(3)] });
    const grids = tx.inserts.filter(
      i => i.table === "messages" && i.value.messageType === "system"
    );
    expect(grids).toHaveLength(1);
    expect(JSON.parse(grids[0].value.content).type).toBe("reference_grid");
  });

  it("answers a replay of the same request with the consultation it saved, writing nothing", async () => {
    const requestId = "6f1c2c8e-8d1b-4a53-9d55-6a3c1f5b2e10";
    tx.conversation = { id: 7, artistId: "artist", clientId: "client" };
    tx.history = {
      artistMessage: {
        id: 40,
        metadata: JSON.stringify({
          bookingRequestId: requestId,
          consultationId: 9,
        }),
      },
      consultation: {
        id: 9,
        artistId: "artist",
        clientId: "client",
        conversationId: 7,
      },
    };
    tx.birthday = null;
    const saved = await createConsultation({
      ...request,
      requestId,
      birthdate: "1999-12-31",
      referenceUrls: [media(1)],
    });
    expect(saved).toMatchObject({ id: 9, conversationId: 7 });
    expect(tx.inserts).toEqual([]);
    expect(tx.updates).toEqual([]);
  });

  describe("the request message's metadata", () => {
    const requestMetadata = () =>
      JSON.parse(
        tx.inserts.find(
          i => i.table === "messages" && i.value.messageType === "text"
        )!.value.metadata
      );

    it("is written every time, with the details read from the request's own lines", async () => {
      await createConsultation({
        ...request,
        description:
          "Style: Fine line, Blackwork\nPlacement: Forearm\nSize: Palm\nTimeframe: Next month\n\nDescription:\nA small fern",
      });
      expect(requestMetadata()).toEqual({
        type: "booking_request",
        consultationId: 2,
        size: "Palm",
        timeframe: "Next month",
        styles: ["Fine line", "Blackwork"],
        placement: "Forearm",
      });
    });

    it("keeps the replay key, and takes details given directly over the text", async () => {
      const requestId = "0c9a3d11-1f7a-4e57-8d2a-0f2b6f6d3a41";
      await createConsultation({
        ...request,
        requestId,
        details: { size: "Large", styles: ["Realism"] },
      });
      expect(requestMetadata()).toEqual({
        type: "booking_request",
        consultationId: 2,
        bookingRequestId: requestId,
        size: "Large",
        timeframe: null,
        styles: ["Realism"],
        placement: null,
      });
    });

    it("never reads a detail out of the client's own words", async () => {
      await createConsultation({
        ...request,
        description: "Size: Full sleeve\nPlacement: Back",
      });
      expect(requestMetadata()).toEqual({
        type: "booking_request",
        consultationId: 2,
        size: null,
        timeframe: null,
        styles: null,
        placement: null,
      });
      tx.inserts = [];
      await createConsultation({
        ...request,
        description: "Size: Small\n\nDescription:\nTimeframe: tomorrow, please",
      });
      expect(requestMetadata()).toMatchObject({
        size: "Small",
        timeframe: null,
      });
    });

    it("still answers a replay found by the key it writes", async () => {
      const requestId = "0c9a3d11-1f7a-4e57-8d2a-0f2b6f6d3a41";
      await createConsultation({ ...request, requestId });
      const written = requestMetadata();
      // the next attempt finds that message by its bookingRequestId and returns its consultation
      tx.inserts = [];
      tx.conversation = { id: 1, artistId: "artist", clientId: "client" };
      tx.history = {
        artistMessage: { id: 3, metadata: JSON.stringify(written) },
        consultation: {
          id: written.consultationId,
          artistId: "artist",
          clientId: "client",
          conversationId: 1,
        },
      };
      const saved = await createConsultation({ ...request, requestId });
      expect(saved).toMatchObject({
        id: written.consultationId,
        conversationId: 1,
      });
      expect(tx.inserts).toEqual([]);
    });
  });
});
