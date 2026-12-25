// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  updated: [] as { table: string; value: any }[],
  queried: [] as string[],
}));
vi.mock("../db", () => ({
  getDb: async () => {
    // Reads the column = value pairs out of a drizzle eq()/and() condition.
    const pairs = (node: any, out: [string, unknown][] = []) => {
      const chunks: any[] = node?.queryChunks ?? [];
      chunks.forEach((chunk, index) => {
        if (chunk?.queryChunks) pairs(chunk, out);
        else if (chunk?.name && chunk?.table) {
          const next = chunks[index + 2];
          out.push([chunk.name, next?.value ?? next]);
        }
      });
      return out;
    };
    const find = (name: string) => ({
      findFirst: async ({ where }: any) => {
        state.queried.push(name);
        const wanted = pairs(where);
        if (!wanted.length) throw new Error("unreadable condition");
        return state.tables[name]?.find(row =>
          wanted.every(([column, value]) => row[column] === value)
        );
      },
    });
    return {
      // the portfolio lookup of checkRequestPhotos: column = value and IN (...)
      select: () => ({
        from: (table: any) => ({
          where: async (where: any) => {
            const name = getTableName(table);
            state.queried.push(name);
            const wanted: [string, unknown[]][] = [];
            const walk = (node: any) => {
              const chunks: any[] = node?.queryChunks ?? [];
              chunks.forEach((chunk, index) => {
                if (chunk?.queryChunks) walk(chunk);
                else if (chunk?.name && chunk?.table) {
                  const next = chunks[index + 2];
                  wanted.push([
                    chunk.name,
                    Array.isArray(next)
                      ? next.map((item: any) => item?.value ?? item)
                      : [next?.value ?? next],
                  ]);
                }
              });
            };
            walk(where);
            const artistId = wanted.find(([column]) => column === "artistId");
            const urls = new Set(
              wanted
                .filter(([column]) => column !== "artistId")
                .flatMap(([, values]) => values)
            );
            return (state.tables[name] ?? []).filter(
              row =>
                row.artistId === artistId?.[1][0] &&
                (urls.has(row.imageUrl) || urls.has(row.cdnUrl))
            );
          },
        }),
      }),
      query: {
        funnelSessions: find("funnel_sessions"),
        users: find("users"),
        artistSettings: find("artist_settings"),
        conversations: find("conversations"),
        leads: find("leads"),
      },
      insert: (table: any) => ({
        values: async (value: any) => {
          const rows = (state.tables[getTableName(table)] ||= []);
          rows.push({ ...value, id: value.id ?? rows.length + 1 });
          return [{ insertId: rows.length }];
        },
      }),
      update: (table: any) => ({
        set: (value: any) => ({
          where: async () => {
            state.updated.push({ table: getTableName(table), value });
          },
        }),
      }),
    };
  },
}));
import { registerPublicFunnelRoutes } from "./publicFunnelRoutes";

const routes: Record<string, (req: any, res: any) => Promise<unknown>> = {};
vi.spyOn(console, "log").mockImplementation(() => {});
registerPublicFunnelRoutes({
  get: (path: string, handler: any) => (routes["GET " + path] = handler),
  post: (path: string, handler: any) => (routes["POST " + path] = handler),
} as any);

const body = () => ({
  artistId: "artist-1",
  sessionId: "session-1",
  acceptedTerms: true,
  intent: { projectType: "sleeve", projectDescription: "A botanical sleeve" },
  contact: {
    firstName: "Mallory",
    lastName: "Typed",
    email: "Owner@Example.com",
    phone: "0400111222",
    birthdate: "1990-04-05",
    city: "Brisbane",
    country: "Australia",
  },
  style: {
    referenceImages: ["https://pub-test.r2.dev/requests/private-photo.jpg"],
  },
});
const media = (name: string) => `https://pub-test.r2.dev/requests/${name}.jpg`;
async function submit(payload: any) {
  const res = {
    statusCode: 200,
    body: undefined as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(value: any) {
      this.body = value;
      return this;
    },
  };
  await routes["POST /api/public/funnel/submit"]({ body: payload }, res);
  return res;
}
const logged = () =>
  [...vi.mocked(console.log).mock.calls, ...vi.mocked(console.error).mock.calls]
    .flat()
    .map(String)
    .join("\n");

const artist = { id: "artist-1", role: "artist" };
// the artist's booking page is on unless a test pauses it
const taking = () => ({
  userId: "artist-1",
  timeZone: "Australia/Brisbane",
  funnelEnabled: 1,
});
const owner = {
  id: "user-owner",
  role: "client",
  email: "owner@example.com",
  name: "Real Owner",
};
const written = () =>
  Object.fromEntries(
    Object.entries(state.tables).filter(
      ([name]) => !["users", "artist_settings", "portfolios"].includes(name)
    )
  );

process.env.R2_PUBLIC_URL = "https://pub-test.r2.dev";
beforeEach(() => {
  state.tables = { users: [{ ...artist }], artist_settings: [taking()] };
  state.updated = [];
  state.queried = [];
  vi.useRealTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("public funnel submission", () => {
  it("never reads, changes or links an account that matches the typed email", async () => {
    state.tables.users.push({ ...owner });
    const res = await submit(body());
    expect(res.body).toEqual({ success: true, leadId: 1 });
    expect(state.updated.map(item => item.table)).not.toContain("users");
    expect(state.tables.users).toEqual([artist, owner]);
    expect(state.tables.leads[0]).toMatchObject({
      artistId: "artist-1",
      clientName: "Mallory Typed",
      clientEmail: "owner@example.com",
      clientPhone: "0400111222",
      clientBirthdate: "1990-04-05",
    });
    // An unlinked lead cannot be used to pass the artist/client relationship check.
    expect(state.tables.leads[0].clientId ?? null).toBeNull();
    expect(state.tables.conversations).toBeUndefined();
    expect(JSON.stringify(written())).not.toContain("user-owner");
  });
  it("does not create an account for a typed email", async () => {
    await submit(body());
    expect(state.tables.users).toEqual([artist]);
    expect(state.tables.leads).toHaveLength(1);
  });
  it("answers the same way whether or not the email already has an account", async () => {
    const fresh = await submit(body());
    state.tables = {
      users: [{ ...artist }, { ...owner }],
      artist_settings: [taking()],
    };
    const existing = await submit(body());
    expect(existing.body).toEqual(fresh.body);
  });
  it("adds a new lead instead of replacing an earlier request from the same email", async () => {
    const earlier = {
      id: 1,
      artistId: "artist-1",
      clientEmail: "owner@example.com",
      clientPhone: "0499999999",
      funnelSessionId: "the-real-clients-session",
    };
    state.tables.leads = [{ ...earlier }];
    const res = await submit(body());
    expect(res.body).toEqual({ success: true, leadId: 2 });
    expect(state.tables.leads[0]).toEqual(earlier);
    expect(state.updated.filter(item => item.value.clientPhone)).toEqual([]);
  });
  it("updates its own lead when the same session is sent again", async () => {
    await submit(body());
    const again = await submit({
      ...body(),
      contact: { ...body().contact, phone: "0400333444" },
    });
    expect(again.body).toEqual({ success: true, leadId: 1 });
    expect(state.tables.leads).toHaveLength(1);
    expect(
      state.updated.find(item => item.table === "leads")?.value
    ).toMatchObject({ clientPhone: "0400333444" });
  });
  it("rejects an artistId that is not an artist before saving anything", async () => {
    state.tables.users.push({ ...owner });
    for (const artistId of ["user-owner", "nobody", "x".repeat(65)]) {
      const res = await submit({ ...body(), artistId });
      expect(res.statusCode).toBe(400);
    }
    expect(written()).toEqual({});
    expect(logged()).not.toContain("user-owner");
  });
  it("logs the artist and lead ids but none of the submitted details", async () => {
    await submit(body());
    const output = logged();
    expect(output).toContain("artistId=artist-1 leadId=1");
    for (const secret of [
      "owner@example.com",
      "Owner@Example.com",
      "Mallory",
      "0400111222",
      "1990-04-05",
      "private-photo",
      "Brisbane",
    ])
      expect(output).not.toContain(secret);
  });
  it("rejects anyone under 18 or without a real date of birth", async () => {
    const year = new Date().getFullYear();
    for (const birthdate of [
      `${year - 17}-01-01`,
      "2001-02-30",
      "",
      undefined,
    ]) {
      const res = await submit({
        ...body(),
        contact: { ...body().contact, birthdate },
      });
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        error: "You must be 18 or over to request a tattoo booking.",
      });
    }
    expect(written()).toEqual({});
  });
  it("counts the 18th birthday from the start of the day in the artist's time zone", async () => {
    // 14:30 UTC on 13 Nov: already the 14th in Brisbane, still the 13th in New York.
    vi.useFakeTimers({ now: new Date("2026-11-13T14:30:00Z") });
    const turning18 = {
      ...body(),
      contact: { ...body().contact, birthdate: "2008-11-14" },
    };
    state.tables.artist_settings = [
      { ...taking(), timeZone: "America/New_York" },
    ];
    expect((await submit(turning18)).statusCode).toBe(400);
    state.tables.artist_settings[0].timeZone = "Australia/Brisbane";
    expect((await submit(turning18)).body).toEqual({
      success: true,
      leadId: 1,
    });
  });
  it("rejects a submission that has not accepted the terms", async () => {
    for (const acceptedTerms of [false, undefined, "true"]) {
      const res = await submit({ ...body(), acceptedTerms });
      expect(res.statusCode).toBe(400);
    }
    expect(written()).toEqual({});
  });
});

describe("a paused booking page", () => {
  for (const [why, settings] of [
    ["switched off", { ...taking(), funnelEnabled: 0 }],
    ["never switched on", { ...taking(), funnelEnabled: null }],
  ] as const)
    it(`refuses with 409 and writes no session, lead, consultation or conversation when ${why}`, async () => {
      state.tables.artist_settings = [{ ...settings }];
      const res = await submit(body());
      expect(res.statusCode).toBe(409);
      expect(res.body).toEqual({
        error: "This artist isn't taking new requests right now.",
        code: "requests_paused",
      });
      expect(written()).toEqual({});
      expect(state.updated).toEqual([]);
    });

  it("refuses an artist with no settings at all", async () => {
    state.tables.artist_settings = [];
    const res = await submit(body());
    expect(res.statusCode).toBe(409);
    expect(written()).toEqual({});
  });

  it("refuses a resend of an earlier session too, leaving its lead as it was", async () => {
    await submit(body());
    const lead = { ...state.tables.leads[0] };
    state.updated = [];
    state.tables.artist_settings = [{ ...taking(), funnelEnabled: 0 }];
    const res = await submit({
      ...body(),
      contact: { ...body().contact, phone: "0400333444" },
    });
    expect(res.statusCode).toBe(409);
    expect(state.tables.leads).toEqual([lead]);
    expect(state.updated).toEqual([]);
  });

  it("takes the request again once the page is back on", async () => {
    state.tables.artist_settings = [{ ...taking(), funnelEnabled: 0 }];
    expect((await submit(body())).statusCode).toBe(409);
    state.tables.artist_settings = [taking()];
    expect((await submit(body())).body).toEqual({ success: true, leadId: 1 });
  });
});

describe("request photos", () => {
  const withPhotos = (references: unknown, placements?: unknown) => ({
    ...body(),
    style: { stylePreferences: ["fine line"], referenceImages: references },
    ...(placements === undefined
      ? {}
      : { bodyPlacement: { placementImages: placements } }),
  });
  const refusedWithNothingWritten = (res: any) => {
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: "Add up to 10 photos from your device or this artist's work.",
    });
    expect(written()).toEqual({});
    expect(state.updated).toEqual([]);
  };

  it("stores photos from our media host on the session and lead", async () => {
    const res = await submit(withPhotos([media("a")], [media("b")]));
    expect(res.body).toEqual({ success: true, leadId: 1 });
    expect(JSON.parse(state.tables.leads[0].referenceImages)).toEqual([
      media("a"),
    ]);
    expect(JSON.parse(state.tables.leads[0].bodyPlacementImages)).toEqual([
      media("b"),
    ]);
    const stepData = JSON.parse(state.tables.funnel_sessions[0].stepData);
    expect(stepData.style.referenceImages).toEqual([media("a")]);
    expect(stepData.style.stylePreferences).toEqual(["fine line"]);
    expect(stepData.bodyPlacement.placementImages).toEqual([media("b")]);
  });

  it("refuses 11 photos across both lists before any write", async () => {
    const eleven = Array.from({ length: 11 }, (_, i) => media(`p${i}`));
    refusedWithNothingWritten(
      await submit(withPhotos(eleven.slice(0, 6), eleven.slice(6)))
    );
    expect(state.queried).not.toContain("funnel_sessions");
    expect(state.queried).not.toContain("leads");
  });

  it("takes 10 photos, with duplicates collapsed", async () => {
    const ten = Array.from({ length: 10 }, (_, i) => media(`p${i}`));
    const res = await submit(withPhotos([...ten, ten[0]], [ten[1]]));
    expect(res.body).toEqual({ success: true, leadId: 1 });
    expect(JSON.parse(state.tables.leads[0].referenceImages)).toEqual(ten);
    expect(state.tables.leads[0].bodyPlacementImages).toBeNull();
  });

  it("refuses a photo on a foreign or look-alike host", async () => {
    for (const url of [
      "https://cdn.example.com/private-photo.jpg",
      "https://pub-test.r2.dev.evil.com/requests/a.jpg",
      "http://pub-test.r2.dev/requests/a.jpg",
      "https://pub-test.r2.dev/requests/../a.jpg",
    ])
      refusedWithNothingWritten(await submit(withPhotos([url])));
  });

  it("accepts the artist's own work and refuses another artist's", async () => {
    state.tables.portfolios = [
      {
        artistId: "artist-1",
        imageUrl: "https://ink.example.com/own.jpg",
        cdnUrl: "https://scontent.cdninstagram.com/own.jpg",
      },
      {
        artistId: "artist-2",
        imageUrl: "https://ink.example.com/theirs.jpg",
        cdnUrl: null,
      },
    ];
    refusedWithNothingWritten(
      await submit(withPhotos(["https://ink.example.com/theirs.jpg"]))
    );
    const res = await submit(
      withPhotos(
        ["https://ink.example.com/own.jpg"],
        ["https://scontent.cdninstagram.com/own.jpg"]
      )
    );
    expect(res.body).toEqual({ success: true, leadId: 1 });
  });

  it("refuses photo lists that are not lists of text", async () => {
    for (const [references, placements] of [
      ["https://pub-test.r2.dev/requests/a.jpg", undefined],
      [[{ url: media("a") }], undefined],
      [[media("a")], "nope"],
      [[media("a")], [5]],
    ])
      refusedWithNothingWritten(
        await submit(withPhotos(references, placements))
      );
  });

  it("takes a request with no photos at all", async () => {
    const { style: _style, ...noPhotos } = body();
    const res = await submit(noPhotos);
    expect(res.body).toEqual({ success: true, leadId: 1 });
    expect(state.tables.leads[0].referenceImages).toBeNull();
  });

  it("checks photos after the paused-page refusal", async () => {
    state.tables.artist_settings = [{ ...taking(), funnelEnabled: 0 }];
    const res = await submit(withPhotos(["https://cdn.example.com/a.jpg"]));
    expect(res.statusCode).toBe(409);
  });
});

describe("the retired public artist address", () => {
  it("answers gone and reads nothing, so hidden services and prices stay private", async () => {
    state.queried.length = 0;
    const res = {
      statusCode: 200,
      body: undefined as any,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(value: any) {
        this.body = value;
        return this;
      },
    };
    await routes["GET /api/public/artist/:slug"](
      { params: { slug: "mia" } },
      res
    );
    expect(res.statusCode).toBe(410);
    expect(Object.keys(res.body)).toEqual(["error"]);
    expect(state.queried).toEqual([]);
  });
});
