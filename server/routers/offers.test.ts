// @vitest-environment node
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
const state = vi.hoisted(() => ({
  db: {} as any,
  timeZone: undefined as string | undefined,
}));
vi.mock("../services/core", () => ({
  withDatabaseTransaction: (work: any) => work(state.db),
}));
vi.mock("../db", () => ({
  getArtistSettings: async () => ({
    subscriptionTier: "top",
    timeZone: state.timeZone,
  }),
}));
import * as schema from "../../drizzle/schema";
import { offersRouter } from "./offers";
const caller = (role = "client") =>
  offersRouter.createCaller({ user: { id: "client-1", role } } as any);
beforeEach(() => {
  vi.stubEnv("IVORY_OFFERS_ENABLED", "true");
  state.db = {};
  state.timeZone = undefined;
});
afterEach(() => vi.unstubAllEnvs());
describe("offer access and activation", () => {
  it("returns an empty feature state before activation without reading new tables", async () => {
    vi.stubEnv("IVORY_OFFERS_ENABLED", "false");
    const result = await caller().list();
    expect(result.enabled).toBe(false);
    expect(result.offers).toEqual([]);
  });
  it("does not let clients preview other clients or issue campaigns", async () => {
    await expect(
      caller().audience({ minSpendCents: 0, minBookings: 0, inactiveDays: 0 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller().issue({
        id: 1,
        filters: { minSpendCents: 0, minBookings: 0, inactiveDays: 0 },
        expectedCount: 1,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("does not let clients archive artist campaigns", async () => {
    await expect(caller().archive({ id: 1 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("prevents transfer or use when the ownership-scoped lookup finds no offer", async () => {
    state.db = {
      select: () => ({
        from: () => ({ where: () => ({ for: async () => [] }) }),
      }),
    };
    await expect(
      caller().transfer({ id: 55, email: "someone@example.com" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller().use({ id: 55 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
  it("lets a gift recipient contact the artist without an existing conversation",async()=>{
    const offer={id:1,artistId:"artist",clientId:"client-1",remainingValue:5000,rulesJson:JSON.stringify({name:"Gift",kind:"voucher",valueType:"fixed",value:5000,currency:"AUD",eligibility:"unpaid",expiresAt:null,sittingFrom:null,sittingUntil:null})};
    const writes:any[]=[];
    state.db={select:()=>({from:(table:any)=>({where:()=>({limit:async()=>[],for:async()=>table===schema.clientOffers?[offer]:[{id:"client-1"}]})})}),query:{conversations:{findFirst:async()=>null}},insert:(table:any)=>({values:async(values:any)=>{writes.push({table,values});return [{insertId:42}];}}),update:()=>({set:()=>({where:async()=>{}})})};
    const result=await caller().use({id:1});
    expect(result.conversationId).toBe(42);
    expect(writes.find(w=>w.table===schema.conversations)?.values).toMatchObject({artistId:"artist",clientId:"client-1"});
    expect(writes.find(w=>w.table===schema.messages)?.values.conversationId).toBe(42);
    expect(writes.some(w=>w.table===schema.notificationOutbox)).toBe(true);
  });

});

describe("the client's offers", () => {
  it("carry the zone of the artist who made each one", async () => {
    const rules = {
      name: "Summer offer",
      kind: "discount",
      valueType: "percentage",
      value: 10,
      currency: "AUD",
      eligibility: "new",
      expiresAt: "2027-02-17T12:59:59.000Z",
      sittingFrom: null,
      sittingUntil: null,
    };
    const offer = (id: number, artistId: string, to = {}) => ({
      offer: {
        id,
        artistId,
        clientId: "client-1",
        transferTo: null,
        rulesJson: JSON.stringify(rules),
        ...to,
      },
      artistName: artistId,
    });
    const zones = vi.fn(async () => [
      { userId: "perth", timeZone: "Australia/Perth" },
    ]);
    let rows = [
      offer(1, "perth"),
      offer(2, "unset"),
      offer(3, "perth", { clientId: "friend", transferTo: "client-1" }),
    ];
    state.db = {
      select: () => ({
        from: (table: any) =>
          table === schema.artistSettings
            ? { where: zones }
            : { innerJoin: () => ({ where: async () => rows }) },
      }),
    };
    const list = await caller().list();
    expect(list.offers.map(o => [o.id, o.artistTimeZone])).toEqual([
      [1, "Australia/Perth"],
      [2, "Australia/Brisbane"],
    ]);
    expect(list.incoming.map(o => o.artistTimeZone)).toEqual([
      "Australia/Perth",
    ]);
    rows = [];
    zones.mockClear();
    expect((await caller().list()).offers).toEqual([]);
    expect(zones).not.toHaveBeenCalled();
  });
});

describe("conversation promotion recipient", () => {
  for (const [clientId, expected] of [["client-b", 1], ["unrelated-client", 0]] as const) {
    it(`limits the audience for ${clientId} to ${expected}`, async () => {
      state.db = { select: () => ({ from: (table: any) => ({ where: async () =>
        table === schema.conversations ? [{ id: "client-a" }, { id: "client-b" }] : []
      }) }) };
      const result = await caller("artist").audience({ clientId });
      expect(result.count).toBe(expected);
    });
  }
});

describe("preset and manual audiences", () => {
  beforeEach(() => {
    state.db = { select: () => ({ from: (table: any) => ({ where: async () => {
      if (table === schema.conversations) return [{ id: "a" }, { id: "b" }];
      if (table === schema.users) return [{ id: "a", city: "Brisbane", birthday: "1990-10-10 00:00:00" }, { id: "b", city: "Sydney", birthday: null }];
      return [];
    } }) }) };
  });
  it("intersects manual selection with the artist's clients", async () => {
    expect((await caller("artist").audience({ clientIds: ["a", "outsider"] })).clientIds).toEqual(["a"]);
    expect((await caller("artist").audience({ clientIds: [] })).count).toBe(0);
  });
  it("combines birthday month and city without matching missing data", async () => {
    expect((await caller("artist").audience({ birthdayMonth: 10, city: " brisbane " })).clientIds).toEqual(["a"]);
    expect((await caller("artist").audience({ birthdayMonth: 10, city: "Sydney" })).count).toBe(0);
  });
});

describe("audience by what is booked", () => {
  const future = new Date(Date.now() + 7 * 86400000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  const past = "2020-01-01 10:00:00";
  beforeEach(() => {
    state.db = {
      select: () => ({
        from: (table: any) => ({
          where: async () => {
            if (table === schema.conversations)
              return [{ id: "booked" }, { id: "pending" }, { id: "done" }, { id: "new" }];
            if (table === schema.appointments)
              return [
                { clientId: "booked", status: "confirmed", startTime: future },
                { clientId: "pending", status: "pending", startTime: future },
                { clientId: "done", status: "completed", startTime: past },
                { clientId: "done", status: "confirmed", startTime: past },
              ];
            return [];
          },
        }),
      }),
    };
  });
  it("keeps only people with nothing booked when hasUpcoming is false", async () => {
    const result = await caller("artist").audience({ hasUpcoming: false });
    expect(result.clientIds).toEqual(["done", "new"]);
  });
  it("keeps only people with a confirmed or pending sitting still to come when true", async () => {
    const result = await caller("artist").audience({ hasUpcoming: true });
    expect(result.clientIds).toEqual(["booked", "pending"]);
  });
  it("leaves the audience unchanged when left out", async () => {
    expect((await caller("artist").audience({})).count).toBe(4);
  });
});

describe("saving an offer", () => {
  const rules = {
    name: "Summer offer",
    description: "",
    kind: "discount" as const,
    valueType: "percentage" as const,
    value: 10,
    currency: "AUD" as const,
    eligibility: "new" as const,
    sittingFrom: null,
    sittingUntil: null,
    backgroundImageUrl: "",
  };
  it("ends it with its last day in the artist's zone, whatever time an older screen sent", async () => {
    const saved: any[] = [];
    state.db = {
      insert: () => ({
        values: async (v: any) => {
          saved.push(JSON.parse(v.rulesJson).expiresAt);
          return [{ insertId: 1 }];
        },
      }),
    };
    const save = (expiresAt: string | null) =>
      caller("artist").save({ rules: { ...rules, expiresAt } });
    state.timeZone = "Australia/Sydney";
    await save("2099-02-17T03:00:00.000Z");
    state.timeZone = "Australia/Perth";
    await save("2099-02-17T03:00:00.000Z");
    // already the end of the day, and no end at all: kept as they are
    await save("2099-02-17T15:59:59.000Z");
    await save(null);
    expect(saved).toEqual([
      "2099-02-17T12:59:59.000Z",
      "2099-02-17T15:59:59.000Z",
      "2099-02-17T15:59:59.000Z",
      null,
    ]);
  });
  it("refuses in plain words while offers are switched off", async () => {
    vi.stubEnv("IVORY_OFFERS_ENABLED", "false");
    const refused = await caller("artist")
      .save({ rules: { ...rules, expiresAt: null } })
      .catch(e => e);
    expect(refused.message).toBe("Offers are not available right now.");
  });
});
