import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
const store = vi.hoisted(
  () => new Map<string, { revision: number; state: string }>()
);
vi.mock("../services/core", () => {
  const database = {
    execute: async (statement: any) => {
      const query = new MySqlDialect().sqlToQuery(statement);
      const p = query.params;
      if (query.sql.startsWith("INSERT")) {
        const id = String(p[0]);
        if (!store.has(id)) store.set(id, { revision: 0, state: String(p[1]) });
        return [{}, []];
      }
      if (query.sql.startsWith("SELECT")) {
        const row = store.get(String(p[0]));
        return [row ? [row] : [], []];
      }
      if (query.sql.startsWith("UPDATE")) {
        store.set(String(p[2]), {
          revision: Number(p[0]),
          state: String(p[1]),
        });
        return [{}, []];
      }
      throw new Error("Unexpected table access");
    },
  };
  return {
    getDb: async () => database,
    withDatabaseTransaction: async (work: any) => work(database),
  };
});
import { practiceRouter } from "./practice";
function caller(id = "artist-a", role = "artist") {
  return practiceRouter.createCaller({
    user: { id, role },
    req: {},
    res: {},
  } as any);
}
beforeEach(() => store.clear());
describe("practice API ownership and revision control", () => {
  it("persists independent sessions for two artists", async () => {
    const a = caller();
    const b = caller("artist-b");
    await a.session();
    await b.session();
    const changed = await a.command({
      revision: 0,
      action: "start",
      chapterId: "enquiry",
    });
    expect(changed.chapterId).toBe("enquiry");
    expect((await b.session()).chapterId).toBeNull();
    expect(store.size).toBe(2);
  });
  it.each(["client", "merchant", "master_dev", "disabled_artist"])(
    "denies %s roles",
    async role => {
      await expect(caller("wrong", role).session()).rejects.toThrow();
      expect(store.size).toBe(0);
    }
  );
  it("rejects stale commands rather than overwriting newer progress", async () => {
    const a = caller();
    await a.session();
    await a.command({ revision: 0, action: "start", chapterId: "enquiry" });
    await expect(a.command({ revision: 0, action: "reset" })).rejects.toThrow(
      "another tab"
    );
    expect((await a.session()).chapterId).toBe("enquiry");
  });
  it("persists no changes after a simulated failure", async () => {
    const a = caller();
    await a.session();
    await a.command({ revision: 0, action: "start", chapterId: "enquiry" });
    await expect(
      a.command({
        revision: 1,
        action: "advance",
        stepId: "request",
        outcome: "failure",
      })
    ).rejects.toThrow("nothing changed");
    expect((await a.session()).revision).toBe(1);
  });
  it("rejects unknown steps without changing a booking", async () => {
    const a = caller();
    await a.session();
    await a.command({ revision: 0, action: "start", chapterId: "enquiry" });
    await expect(
      a.command({ revision: 1, action: "advance", stepId: "balance" })
    ).rejects.toThrow("already changed");
    expect((await a.session()).booking.paid).toBe(25000);
  });
  it("reset only touches the calling artist session", async () => {
    const a = caller();
    const b = caller("artist-b");
    await a.session();
    await b.session();
    await b.command({ revision: 0, action: "start", chapterId: "voucher" });
    await a.command({ revision: 0, action: "reset" });
    expect((await b.session()).chapterId).toBe("voucher");
  });
});

describe("real-control practice API", () => {
  it("persists a control action only for the authenticated artist", async () => {
    const a = caller(),
      b = caller("artist-b");
    await a.session();
    await b.session();
    const result = await a.controlMutation({
      revision: 0,
      path: "messages.send",
      input: { conversationId: 999, content: "Mock question" },
    });
    expect(result.state.messages.at(-1)?.text).toBe("Mock question");
    expect((await b.session()).messages).not.toEqual(result.state.messages);
    expect(
      (await a.controlQuery({ path: "conversations.getById", input: 999 })).id
    ).toBe(1);
  });
  it("rejects stale control actions without replacing progress", async () => {
    const a = caller();
    await a.session();
    await a.controlMutation({
      revision: 0,
      path: "messages.send",
      input: { content: "First" },
    });
    await expect(
      a.controlMutation({
        revision: 0,
        path: "messages.send",
        input: { content: "Stale" },
      })
    ).rejects.toThrow("Practice changed");
    expect((await a.session()).messages.at(-1)?.text).toBe("First");
  });
  it("rejects non-artist access to the control adapter", async () => {
    await expect(
      caller("client", "client").controlQuery({ path: "auth.me" })
    ).rejects.toThrow();
    expect(store.size).toBe(0);
  });
  it("cannot call a provider through the control mutation endpoint", async () => {
    await expect(
      caller().controlMutation({
        revision: 0,
        path: "upload.realProviderUpload" as any,
        input: {},
      })
    ).rejects.toThrow();
    expect(store.size).toBe(0);
  });
});

describe("practice twins of the batch 1 to 5 procedures through the API", () => {
  afterEach(() => vi.useRealTimers());
  /** Monday 14 December 2026, 7 am in Brisbane. */
  const MONDAY = new Date("2026-12-13T21:00:00Z");
  const nine = (date: number) =>
    new Date(Date.UTC(2026, 11, date - 1, 23)).toISOString();

  it("answers the new reads, with the Dates the screens send", async () => {
    vi.useFakeTimers({ now: MONDAY, toFake: ["Date"] });
    const a = caller();
    await a.session();
    const free = await a.controlQuery({
      path: "appointments.freeSlots",
      input: {
        from: new Date(nine(14)),
        to: new Date(nine(16)),
        minutes: 480,
      },
    });
    // today is the seeded sitting, Alex's; Tuesday is free
    expect(free.slots.map((s: any) => s.start)).toEqual([nine(15)]);
    expect(free.busy[0]).toMatchObject({
      kind: "sitting",
      clientName: "Alex Taylor",
    });
    expect(
      await a.controlQuery({
        path: "booking.publicOpenings",
        input: { slug: "practice-artist" },
      })
    ).toBeNull();
    expect(
      (await a.controlQuery({ path: "payouts.ledgerHistory", input: {} }))
        .entries
    ).toHaveLength(1);
  });

  it("keeps a read's refusal code, so the screen reads it as a live one", async () => {
    const a = caller();
    await a.session();
    await expect(
      a.controlQuery({ path: "reschedules.get", input: { id: 999 } })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      a.controlQuery({
        path: "appointments.freeSlots",
        input: {
          from: new Date(nine(16)),
          to: new Date(nine(15)),
          minutes: 60,
        },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Choose an end after the start.",
    });
  });

  it("saves a quote, a reminder and a refusal only in the artist's own practice row", async () => {
    vi.useFakeTimers({ now: MONDAY, toFake: ["Date"] });
    const a = caller();
    await a.session();
    await a.controlMutation({
      revision: 0,
      path: "artistSettings.upsert",
      input: { quoteHoldHours: 48 },
    });
    const sent = await a.controlMutation({
      revision: 1,
      path: "sessionPlans.create",
      input: {
        conversationId: 1,
        serviceName: "Full-day tattoo",
        sessions: [
          {
            sessionIndex: 1,
            startsAt: nine(17),
            durationMinutes: 480,
            estimateCents: 100000,
            depositCents: 25000,
          },
        ],
      },
    });
    expect(sent.data).toMatchObject({ sessionPlanId: 1 });
    const reminded = await a.controlMutation({
      revision: 2,
      path: "sessionPlans.remind",
      input: { sessionPlanId: 1 },
    });
    expect(reminded.data).toEqual({ nudgedAt: MONDAY.toISOString() });
    // a second reminder within 12 hours is refused with the live words; nothing is saved
    await expect(
      a.controlMutation({
        revision: 3,
        path: "sessionPlans.remind",
        input: { sessionPlanId: 1 },
      })
    ).rejects.toThrow("You reminded them at Mon 14 Dec, 7:00 am");
    // with the live code too, so the screen branches as it would on a live refusal
    await expect(
      a.controlMutation({
        revision: 3,
        path: "sessionPlans.remind",
        input: { sessionPlanId: 1 },
      })
    ).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: "You reminded them at Mon 14 Dec, 7:00 am",
    });
    const now = await a.session();
    expect(now.revision).toBe(3);
    expect(
      (
        await a.controlQuery({
          path: "sessionPlans.artistBoard",
          input: { includeLapsed: true },
        })
      ).items
    ).toEqual([
      expect.objectContaining({
        planId: 1,
        status: "pending",
        nudgedAt: MONDAY.toISOString(),
        expiresAt: "2026-12-15T21:00:00.000Z",
      }),
    ]);
    // only the practice row was ever touched: the mock refuses any other table
    expect([...store.keys()]).toEqual(["artist-a"]);
  });

  it("keeps each mutation refusal's code through controlMutation", async () => {
    vi.useFakeTimers({ now: MONDAY, toFake: ["Date"] });
    const a = caller();
    await a.session();
    const added = await a.controlMutation({
      revision: 0,
      path: "conversations.createClient",
      input: { name: "Pat Lee" },
    });
    const clientId = (added.data as any).clientId as string;
    // someone the server would never remove from here
    await expect(
      a.controlMutation({
        revision: 1,
        path: "conversations.removeClient",
        input: { clientId: "practice-sam" },
      })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "This person can't be removed from here.",
    });
    // give the new person a booking, as one made in practice would
    const row = store.get("artist-a")!;
    const state = JSON.parse(row.state);
    state.sandbox.clients = state.sandbox.clients.map((p: any) =>
      p.id === clientId ? { ...p, bookings: 1 } : p
    );
    store.set("artist-a", { ...row, state: JSON.stringify(state) });
    await expect(
      a.controlMutation({
        revision: 1,
        path: "conversations.removeClient",
        input: { clientId },
      })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Tattoi keeps people with messages, bookings or payments.",
    });
    // something that is not a practice refusal still reads as a bad request
    await expect(
      a.controlMutation({
        revision: 1,
        path: "conversations.createClient",
        input: { name: "   " },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await a.session()).revision).toBe(1);
  });
});

describe("practice twins of the batch 6 to 10 procedures through the API", () => {
  it("accepts the new reads and answers them from the practice row", async () => {
    const a = caller();
    await a.session();
    expect(
      await a.controlQuery({
        path: "supplierOrders.getUsualOrder",
        input: { supplierId: 1 },
      })
    ).toEqual({ items: [], coverHours: null });
    expect(
      await a.controlQuery({
        path: "aftercare.checkIns",
        input: { appointmentId: 1 },
      })
    ).toEqual([]);
    expect(
      await a.controlQuery({
        path: "safety.myReports",
        input: { conversationId: 1 },
      })
    ).toEqual([]);
    expect(
      await a.controlQuery({
        path: "sessionPlans.getById",
        input: { sessionPlanId: 1 },
      })
    ).toBeNull();
    expect(
      await a.controlQuery({ path: "artistSettings.get", input: undefined })
    ).toMatchObject({
      showStudioAddress: 0,
      emailSupplierOrders: 0,
      wallpaper: null,
      shareWallpaper: 0,
    });
    expect(
      await a.controlQuery({
        path: "artistSettings.getPublicByArtistId",
        input: { artistId: "practice-artist" },
      })
    ).toMatchObject({ wallpaper: null });
    expect(
      await a.controlQuery({
        path: "conversations.search",
        input: { q: "practice" },
      })
    ).toEqual(expect.any(Array));
    // anything else is still refused before the practice row is read
    await expect(
      a.controlQuery({ path: "supplierOrders.getUsualOrders" as any })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("saves the usual order and the new settings only in the artist's own row", async () => {
    const a = caller();
    await a.session();
    const usual = await a.controlMutation({
      revision: 0,
      path: "supplierOrders.setUsualOrder",
      input: {
        supplierId: 1,
        items: [{ variantId: 21, quantity: 2 }],
        coverHours: 30,
      },
    });
    expect(usual.data).toEqual({ saved: 1 });
    expect(
      await a.controlQuery({
        path: "supplierOrders.getUsualOrder",
        input: { supplierId: 1 },
      })
    ).toMatchObject({
      coverHours: 30,
      items: [
        expect.objectContaining({
          variantId: 21,
          quantity: 2,
          stockExact: true,
          inventoryCount: 12,
        }),
      ],
    });
    await a.controlMutation({
      revision: 1,
      path: "artistSettings.upsert",
      input: {
        wallpaper: "dawn",
        shareWallpaper: true,
        showStudioAddress: 1,
        emailSupplierOrders: 0,
      },
    });
    expect(
      await a.controlQuery({ path: "artistSettings.get", input: undefined })
    ).toMatchObject({ wallpaper: "dawn", shareWallpaper: 1 });
    // another artist's practice row is untouched
    const b = caller("artist-b");
    await b.session();
    expect(
      await b.controlQuery({
        path: "supplierOrders.getUsualOrder",
        input: { supplierId: 1 },
      })
    ).toEqual({ items: [], coverHours: null });
    expect([...store.keys()].sort()).toEqual(["artist-a", "artist-b"]);
  });

  it("keeps the new refusals' codes and saves nothing on them", async () => {
    const a = caller();
    await a.session();
    await expect(
      a.controlMutation({
        revision: 0,
        path: "artistSettings.upsert",
        input: { wallpaper: "neon" },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Choose one of the wallpapers.",
    });
    await expect(
      a.controlMutation({
        revision: 0,
        path: "supplierOrders.setUsualOrder",
        input: { supplierId: 1, items: [{ variantId: 999, quantity: 1 }] },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "Some of these items aren’t in this supplier’s catalogue any more. Refresh and try again.",
    });
    await expect(
      a.controlMutation({
        revision: 0,
        path: "supplierOrders.sendOrderToSupplier",
        input: { orderId: 1 },
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      a.controlMutation({
        revision: 0,
        path: "supplierOrders.markSupplierOrderDelivered",
        input: { orderId: 1 },
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await a.session()).revision).toBe(0);
  });
});
