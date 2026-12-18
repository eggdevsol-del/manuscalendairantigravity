// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "../services/whereTestKit";
const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  values: vi.fn(),
  write: vi.fn(),
}));
const store = vi.hoisted(() => ({
  fake: null as FakeDatabase | null,
  failOutbox: false,
}));
vi.mock("../services/core", () => ({
  withDatabaseTransaction: (work: (tx: any) => Promise<unknown>) =>
    store.fake!.transaction(tx => {
      const insert = tx.insert;
      // a failing outbox write, to show the whole reminder rolls back
      tx.insert = (table: unknown) =>
        store.failOutbox && table === schema.notificationOutbox
          ? {
              values: async () => {
                throw new Error("outbox is down");
              },
            }
          : insert(table);
      return work(tx);
    }),
}));
vi.mock("../db", () => ({
  getDb: async () => ({
    query: { consentForms: { findFirst: mocks.find } },
    update: () => ({
      set: (values: unknown) => {
        mocks.values(values);
        return { where: mocks.write };
      },
    }),
  }),
}));
import { formsRouter } from "./forms";
import type { TrpcContext } from "../_core/context";
const caller = (id: string | null = "client-a") =>
  formsRouter.createCaller({
    user: id ? { id, role: "client" } : null,
    req: {},
    res: {},
  } as TrpcContext);
const signature = "data:image/png;base64,aGVsbG8=";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.find.mockResolvedValue({
    id: 1,
    clientId: "client-a",
    status: "pending",
    formType: "medical_release",
    title: "Medical history",
    content: "1. First question\n2. Second question",
  });
  mocks.write.mockResolvedValue([{ affectedRows: 1 }]);
});
describe("medical signing", () => {
  it("requires authentication and a form belonging to the client", async () => {
    await expect(
      caller(null).signForm({ formId: 1, signature })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    mocks.find.mockResolvedValue(undefined);
    await expect(
      caller().signForm({ formId: 2, signature })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it("rejects omitted answers and preserves yes as well as no", async () => {
    await expect(
      caller().signForm({ formId: 1, signature, answers: { "1": "yes" } })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.write).not.toHaveBeenCalled();
    await caller().signForm({
      formId: 1,
      signature,
      answers: { "1": "yes", "2": "no" },
    });
    expect(JSON.parse(mocks.values.mock.calls[0][0].formData)).toMatchObject({
      answers: { "1": "yes", "2": "no" },
      content: "1. First question\n2. Second question",
      signedBy: "client-a",
      version: 1,
    });
  });
  it("refuses replacement of a signed form and detects concurrent signing", async () => {
    mocks.find.mockResolvedValueOnce({ id: 1, status: "signed" });
    await expect(
      caller().signForm({ formId: 1, signature })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    mocks.write.mockResolvedValue([{ affectedRows: 0 }]);
    await expect(
      caller().signForm({
        formId: 1,
        signature,
        answers: { "1": "no", "2": "no" },
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("Remind them", () => {
  // Friday 18 December 2026, 9:00 am in Brisbane
  const NOW = Date.UTC(2026, 11, 17, 23, 0);
  const at = (hoursFromNow: number) =>
    new Date(NOW + hoursFromNow * 3600000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
  const sitting = (over: Record<string, unknown> = {}) => ({
    id: 7,
    artistId: "artist-a",
    clientId: "client-a",
    conversationId: 31,
    status: "confirmed",
    // Monday 21 December, 10:00 am in Brisbane
    startTime: "2026-12-21 00:00:00",
    endTime: "2026-12-21 04:00:00",
    timeZone: "Australia/Brisbane",
    formsRemindedAt: null,
    ...over,
  });
  const world = (
    over: Record<string, unknown> = {},
    extra: Record<string, Record<string, unknown>[]> = {}
  ) => {
    store.fake = fakeDatabase(
      {
        appointments: [sitting(over)],
        consent_forms: [
          {
            id: 1,
            appointmentId: 7,
            clientId: "client-a",
            artistId: "artist-a",
            status: "pending",
          },
          {
            id: 2,
            appointmentId: 7,
            clientId: "client-a",
            artistId: "artist-a",
            status: "signed",
          },
          // another sitting's unsigned form does not count
          {
            id: 3,
            appointmentId: 8,
            clientId: "client-a",
            artistId: "artist-a",
            status: "pending",
          },
        ],
        artistSettings: [{ userId: "artist-a", timeZone: "Australia/Perth" }],
        user_blocks: [],
        notification_outbox: [],
        messages: [],
        conversations: [{ id: 31, artistId: "artist-a", clientId: "client-a" }],
        ...extra,
      },
      schema
    );
    return store.fake;
  };
  const artist = (id = "artist-a", role = "artist") =>
    formsRouter.createCaller({
      user: { id, role },
      req: {},
      res: {},
    } as TrpcContext);
  const outbox = () => store.fake!.tables.notification_outbox;
  const messages = () => store.fake!.tables.messages;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    store.failOutbox = false;
    world();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stamps the sitting under its row lock, writes the line and queues one push to the client", async () => {
    const result = await artist().remind({ appointmentId: 7 });
    expect(result).toEqual({ remindedAt: new Date(NOW).toISOString() });
    expect(store.fake!.locks).toEqual(["appointments:update"]);
    expect(store.fake!.tables.appointments[0].formsRemindedAt).toBe(
      "2026-12-17 23:00:00"
    );
    expect(messages()).toHaveLength(1);
    expect(messages()[0]).toMatchObject({
      conversationId: 31,
      senderId: "artist-a",
      messageType: "system",
      content:
        "Reminder sent: 1 form to sign before the sitting on Mon 21 Dec, 10:00 am.",
    });
    expect(JSON.parse(messages()[0].metadata)).toEqual({
      type: "forms_reminder",
      appointmentId: 7,
      pendingForms: 1,
    });
    expect(outbox()).toHaveLength(1);
    expect(outbox()[0]).toMatchObject({
      eventType: "push_message",
      status: "pending",
    });
    expect(JSON.parse(outbox()[0].payloadJson)).toEqual({
      targetUserId: "client-a",
      title: "Forms to sign",
      body: "You have 1 form to sign before your sitting on Mon 21 Dec, 10:00 am.",
      url: "/projects/31?session=7&action=forms",
      data: { type: "forms_reminder", appointmentId: 7, conversationId: 31 },
    });
  });

  it("is the sitting's artist's alone", async () => {
    await expect(
      artist("artist-b").remind({ appointmentId: 7 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // an admin is not the sitting's artist either
    await expect(
      artist("admin-1", "admin").remind({ appointmentId: 7 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      formsRouter
        .createCaller({
          user: { id: "client-a", role: "client" },
          req: {},
          res: {},
        } as TrpcContext)
        .remind({ appointmentId: 7 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(artist().remind({ appointmentId: 99 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(outbox()).toHaveLength(0);
    expect(messages()).toHaveLength(0);
    expect(store.fake!.tables.appointments[0].formsRemindedAt).toBeNull();
  });

  it("refuses a sitting that is not confirmed or has started", async () => {
    for (const status of ["pending", "cancelled", "completed", "no-show"]) {
      world({ status });
      await expect(artist().remind({ appointmentId: 7 })).rejects.toMatchObject(
        { code: "BAD_REQUEST" }
      );
    }
    world({ startTime: at(-1), endTime: at(3) });
    await expect(artist().remind({ appointmentId: 7 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "That sitting has already started.",
    });
    expect(outbox()).toHaveLength(0);
  });

  it("refuses when every form is signed", async () => {
    world(
      {},
      {
        consent_forms: [
          {
            id: 2,
            appointmentId: 7,
            clientId: "client-a",
            artistId: "artist-a",
            status: "signed",
          },
        ],
      }
    );
    await expect(artist().remind({ appointmentId: 7 })).rejects.toMatchObject({
      code: "CONFLICT",
      message: "All forms are signed",
    });
    expect(store.fake!.tables.appointments[0].formsRemindedAt).toBeNull();
    expect(outbox()).toHaveLength(0);
  });

  it("reminds once in 20 hours, saying when in the artist's own zone", async () => {
    // 8 hours ago: 1:00 am Friday in Brisbane, where the sitting is, but 11:00 pm Thursday in Perth
    world({ formsRemindedAt: at(-8) });
    await expect(artist().remind({ appointmentId: 7 })).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: "You reminded them at 11:00 pm on Thu 17 Dec.",
    });
    expect(outbox()).toHaveLength(0);
    expect(messages()).toHaveLength(0);
    world({ formsRemindedAt: at(-21) });
    await artist().remind({ appointmentId: 7 });
    expect(outbox()).toHaveLength(1);
  });

  it("sends one reminder when two arrive together, and a retry is refused", async () => {
    const both = await Promise.allSettled([
      artist().remind({ appointmentId: 7 }),
      artist().remind({ appointmentId: 7 }),
    ]);
    expect(both.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(
      (both.find(r => r.status === "rejected") as PromiseRejectedResult).reason
    ).toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(outbox()).toHaveLength(1);
    expect(messages()).toHaveLength(1);
    await expect(artist().remind({ appointmentId: 7 })).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    expect(outbox()).toHaveLength(1);
  });

  it("keeps the line but sends no push to a client who blocked the artist, or was blocked", async () => {
    for (const block of [
      { blockerId: "client-a", blockedId: "artist-a" },
      { blockerId: "artist-a", blockedId: "client-a" },
    ]) {
      world({}, { user_blocks: [block] });
      await artist().remind({ appointmentId: 7 });
      expect(outbox()).toHaveLength(0);
      expect(messages()).toHaveLength(1);
    }
    // someone else's block changes nothing
    world(
      {},
      { user_blocks: [{ blockerId: "client-z", blockedId: "artist-a" }] }
    );
    await artist().remind({ appointmentId: 7 });
    expect(outbox()).toHaveLength(1);
  });

  it("leaves nothing behind when a write fails part way", async () => {
    const fake = world();
    // the push write fails after the stamp and the line were written
    store.failOutbox = true;
    await expect(artist().remind({ appointmentId: 7 })).rejects.toThrow(
      "outbox is down"
    );
    store.failOutbox = false;
    expect(fake.tables.appointments[0].formsRemindedAt).toBeNull();
    expect(fake.tables.messages).toHaveLength(0);
    expect(fake.tables.notification_outbox).toHaveLength(0);
  });
});
