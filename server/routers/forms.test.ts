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
  // the nth form update in a transaction finds nothing to change, as if signed meanwhile
  missUpdate: 0,
}));
vi.mock("../services/core", () => ({
  withDatabaseTransaction: (work: (tx: any) => Promise<unknown>) =>
    store.fake!.transaction(tx => {
      const insert = tx.insert;
      const update = tx.update;
      let updates = 0;
      tx.update = (table: unknown) =>
        table === schema.consentForms && ++updates === store.missUpdate
          ? {
              set: () => ({ where: async () => [{ affectedRows: 0 }] }),
            }
          : update(table);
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

describe("signing every form of a sitting at once", () => {
  const CONSENT = "I agree to the procedure.\n\n**Aftercare** is my own.";
  const MEDICAL = "Answer honestly.\n1. First question\n2. Second question";
  const FORM_9 = "Form 9: I am over 18 and not affected by alcohol.";
  const form = (over: Record<string, unknown>) => ({
    appointmentId: 7,
    clientId: "client-a",
    artistId: "artist-a",
    status: "pending",
    signature: null,
    signedAt: null,
    formData: null,
    ...over,
  });
  const consent = form({
    id: 11,
    formType: "procedure_consent",
    title: "Tattoo Procedure Consent",
    content: CONSENT,
  });
  const medical = form({
    id: 12,
    formType: "medical_release",
    title: "Medical History & Release",
    content: MEDICAL,
  });
  const nine = form({
    id: 13,
    formType: "form_9",
    title: "Form 9",
    content: FORM_9,
  });
  const world = (rows: Record<string, unknown>[] = [consent, medical]) => {
    store.fake = fakeDatabase(
      {
        consent_forms: [
          ...rows,
          // another sitting's form, and another client's, are never part of this signing
          form({
            id: 21,
            appointmentId: 8,
            formType: "procedure_consent",
            title: "Tattoo Procedure Consent",
            content: CONSENT,
          }),
          form({
            id: 31,
            clientId: "client-b",
            formType: "procedure_consent",
            title: "Tattoo Procedure Consent",
            content: CONSENT,
          }),
        ],
      },
      schema
    );
    return store.fake;
  };
  const row = (id: number) =>
    store.fake!.tables.consent_forms.find(r => r.id === id)!;
  const answers = { "1": "no", "2": "yes" } as const;
  const both = {
    formIds: [11, 12],
    signature,
    photoPermission: true,
    answers,
  };
  const untouched = (...ids: number[]) =>
    ids.forEach(id =>
      expect(row(id)).toMatchObject({
        status: "pending",
        signature: null,
        signedAt: null,
        formData: null,
      })
    );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 17, 23, 0));
    store.missUpdate = 0;
    world();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("signs two forms together under the forms' row lock", async () => {
    await expect(caller().signForms(both)).resolves.toEqual({ signed: 2 });
    expect(store.fake!.locks).toEqual([
      "consent_forms:update",
      "consent_forms:update",
    ]);
    for (const id of [11, 12])
      expect(row(id)).toMatchObject({
        status: "signed",
        signature,
        signedAt: expect.any(String),
      });
    expect(row(11).signedAt).toBe(row(12).signedAt);
    expect(JSON.parse(row(12).formData)).toEqual({
      answers: { "1": "no", "2": "yes" },
      photoPermission: false,
      content: MEDICAL,
      title: "Medical History & Release",
      version: 1,
      signedBy: "client-a",
    });
    expect(JSON.parse(row(11).formData)).toEqual({
      answers: {},
      photoPermission: true,
      content: CONSENT,
      title: "Tattoo Procedure Consent",
      version: 1,
      signedBy: "client-a",
    });
    untouched(21, 31);
  });

  it("stores exactly what signForm stores for each form", async () => {
    await caller().signForms(both);
    // signForm, given what the Forms sheet sent each form on its own
    mocks.find.mockResolvedValueOnce({ ...medical });
    await caller().signForm({ formId: 12, signature, answers });
    mocks.find.mockResolvedValueOnce({ ...consent });
    await caller().signForm({ formId: 11, signature, photoPermission: true });
    const [medicalSet, consentSet] = mocks.values.mock.calls.map(c => c[0]);
    for (const [id, set] of [
      [12, medicalSet],
      [11, consentSet],
    ] as const) {
      expect(row(id).formData).toBe(set.formData);
      expect(row(id).signature).toBe(set.signature);
      expect(row(id).signedAt).toBe(set.signedAt);
      expect(row(id).status).toBe(set.status);
    }
  });

  it("keeps only the medical form's own answers", async () => {
    await caller().signForms({
      ...both,
      answers: { "1": "no", "2": "no", "9": "yes" },
    });
    expect(JSON.parse(row(12).formData).answers).toEqual({
      "1": "no",
      "2": "no",
    });
    expect(JSON.parse(row(11).formData).answers).toEqual({});
  });

  it("changes nothing when one of them is already signed", async () => {
    world([{ ...consent, status: "signed", signature }, medical]);
    await expect(caller().signForms(both)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "These forms are already signed. Contact your artist to record an amendment.",
    });
    untouched(12);
    expect(row(11).formData).toBeNull();
  });

  it("does not find another client's form, or one that is gone", async () => {
    await expect(
      caller().signForms({ ...both, formIds: [11, 31] })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller().signForms({ ...both, formIds: [11, 12, 99] })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller("client-b").signForms(both)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(caller(null).signForms(both)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    untouched(11, 12, 31);
  });

  it("refuses to leave a pending Form 9 unsigned", async () => {
    world([consent, medical, nine]);
    await expect(caller().signForms(both)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Your forms changed. Refresh and sign again.",
    });
    untouched(11, 12, 13);
    await expect(
      caller().signForms({ ...both, formIds: [13, 11, 12] })
    ).resolves.toEqual({ signed: 3 });
    expect(JSON.parse(row(13).formData)).toEqual({
      answers: {},
      photoPermission: false,
      content: FORM_9,
      title: "Form 9",
      version: 1,
      signedBy: "client-a",
    });
  });

  it("refuses forms from two sittings in one signing", async () => {
    await expect(
      caller().signForms({ ...both, formIds: [11, 12, 21] })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Your forms changed. Refresh and sign again.",
    });
    untouched(11, 12, 21);
  });

  it("refuses a missing medical answer and signs neither form", async () => {
    await expect(
      caller().signForms({ ...both, answers: { "1": "no" } })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Please answer every medical question.",
    });
    untouched(11, 12);
  });

  it("rolls the first form back when the second cannot be written", async () => {
    store.missUpdate = 2;
    await expect(caller().signForms(both)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "These forms are already signed. Contact your artist to record an amendment.",
    });
    untouched(11, 12);
  });

  it("signs once when the same forms are sent twice at the same moment, and a retry is refused", async () => {
    const results = await Promise.allSettled([
      caller().signForms(both),
      caller().signForms({ ...both, photoPermission: false }),
    ]);
    expect(results.map(r => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(
      (results.find(r => r.status === "rejected") as PromiseRejectedResult)
        .reason
    ).toMatchObject({ code: "CONFLICT" });
    // the first one's record stands
    expect(JSON.parse(row(11).formData).photoPermission).toBe(true);
    await expect(caller().signForms(both)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(JSON.parse(row(11).formData).photoPermission).toBe(true);
  });

  it("takes one to five different forms and a real signature", async () => {
    for (const input of [
      { ...both, formIds: [] },
      { ...both, formIds: [11, 11] },
      { ...both, formIds: [1, 2, 3, 4, 5, 6] },
      { ...both, formIds: [11.5] },
      { ...both, signature: "data:image/jpeg;base64,aGVsbG8=" },
      { ...both, signature: `data:image/png;base64,${"a".repeat(500000)}` },
    ])
      await expect(caller().signForms(input)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    untouched(11, 12);
  });

  it("signs a lone form that has lost its sitting", async () => {
    world([{ ...consent, appointmentId: null }]);
    await expect(
      caller().signForms({ formIds: [11], signature })
    ).resolves.toEqual({ signed: 1 });
    expect(row(11).status).toBe("signed");
  });

  it("signs one set of forms whose sittings were deleted and leaves the other set waiting", async () => {
    // two sittings, with artist A and then artist B, were deleted before the forms were signed
    const orphan = (id: number, over: Record<string, unknown>) =>
      over.formType === "medical_release"
        ? { ...medical, id, appointmentId: null, ...over }
        : { ...consent, id, appointmentId: null, ...over };
    world([
      orphan(41, { formType: "medical_release", artistId: "artist-a" }),
      orphan(42, { formType: "procedure_consent", artistId: "artist-a" }),
      orphan(43, { formType: "medical_release", artistId: "artist-b" }),
      orphan(44, { formType: "procedure_consent", artistId: "artist-b" }),
    ]);
    // one artist's forms are never signed together with another's
    await expect(
      caller().signForms({ ...both, formIds: [41, 44] })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Your forms changed. Refresh and sign again.",
    });
    untouched(41, 42, 43, 44);
    await expect(
      caller().signForms({ ...both, formIds: [41, 42] })
    ).resolves.toEqual({ signed: 2 });
    expect([row(41).status, row(42).status]).toEqual(["signed", "signed"]);
    untouched(43, 44);
    // and the second set signs on its own turn
    await expect(
      caller().signForms({ ...both, formIds: [43, 44] })
    ).resolves.toEqual({ signed: 2 });
    untouched(21, 31);
  });

  it("signs a sitting while forms that lost their sitting still wait", async () => {
    world([
      consent,
      medical,
      { ...nine, id: 51, appointmentId: null },
      { ...medical, id: 52, appointmentId: null, artistId: "artist-b" },
    ]);
    await expect(caller().signForms(both)).resolves.toEqual({ signed: 2 });
    untouched(51, 52);
  });

  it("signs one of each kind when a sitting has a second copy of a form, and the copy after", async () => {
    world([consent, medical, { ...medical, id: 14 }]);
    await expect(caller().signForms(both)).resolves.toEqual({ signed: 2 });
    untouched(14);
    // the copy is the sitting's only form left, so it signs on its own
    await expect(
      caller().signForms({ ...both, formIds: [14] })
    ).resolves.toEqual({ signed: 1 });
    expect(JSON.parse(row(14).formData).answers).toEqual(answers);
  });
});
