// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consultation: undefined as any,
  conversation: undefined as any,
  update: vi.fn(async (id: number, updates: any) => ({ id, ...updates })),
  people: vi.fn(),
  quoted: vi.fn(async () => new Set<number>()),
  list: [] as any[],
  create: vi.fn(async (input: any) => ({ ...input, id: 9, conversationId: 7 })),
}));
vi.mock("../db", () => ({
  getConsultationsForUser: async () => mocks.list,
  getConsultationPeople: mocks.people,
  getQuotedSince: mocks.quoted,
  getConsultation: async () => mocks.consultation,
  getConversationById: async () => mocks.conversation,
  updateConsultation: mocks.update,
  createConsultation: mocks.create,
}));

import { consultationsRouter } from "./consultations";

const as = (id: string, role = "client") =>
  consultationsRouter.createCaller({
    user: { id, role },
    req: {},
    res: {},
  } as any);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.consultation = { id: 1, artistId: "artist", clientId: "client" };
  mocks.conversation = { id: 3, artistId: "artist", clientId: "client" };
});

describe("consultations.update, by the client", () => {
  it("cannot move a request on, writing nothing", async () => {
    for (const status of [
      "pending",
      "responded",
      "scheduled",
      "completed",
    ] as const) {
      await expect(
        as("client").update({ id: 1, status })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "Only your artist can change this request\u2019s status.",
      });
    }
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("may withdraw it", async () => {
    await as("client").update({ id: 1, status: "cancelled" });
    expect(mocks.update).toHaveBeenCalledWith(1, { status: "cancelled" });
  });

  it("has its 'viewed' dropped, as that is the artist's unread marker", async () => {
    await as("client").update({ id: 1, viewed: 1 });
    expect(mocks.update).toHaveBeenCalledWith(1, {});
    await as("client").update({ id: 1, viewed: 1, status: "cancelled" });
    expect(mocks.update).toHaveBeenLastCalledWith(1, { status: "cancelled" });
  });

  it("may still attach the request's own conversation, and no other", async () => {
    await as("client").update({ id: 1, conversationId: 3 });
    expect(mocks.update).toHaveBeenCalledWith(1, { conversationId: 3 });
    mocks.conversation = { id: 4, artistId: "artist", clientId: "someone" };
    await expect(
      as("client").update({ id: 1, conversationId: 4 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("consultations.update, by the artist", () => {
  it("may set any status and mark it viewed", async () => {
    for (const status of [
      "pending",
      "responded",
      "scheduled",
      "completed",
      "cancelled",
    ] as const) {
      await as("artist", "artist").update({ id: 1, status, viewed: 1 });
      expect(mocks.update).toHaveBeenLastCalledWith(1, { status, viewed: 1 });
    }
  });

  it("is not treated as the client on their own test request", async () => {
    mocks.consultation = { id: 1, artistId: "artist", clientId: "artist" };
    await as("artist", "artist").update({ id: 1, status: "scheduled" });
    expect(mocks.update).toHaveBeenCalledWith(1, { status: "scheduled" });
  });

  it("refuses someone outside the request", async () => {
    await expect(
      as("stranger").update({ id: 1, status: "cancelled" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});

describe("consultations.create", () => {
  const base = {
    artistId: "artist",
    subject: "Booking request from Sam",
    description: "A small fern on the forearm",
  };

  it("passes the photos and date of birth through, with the details as lines and no URL list", async () => {
    await as("client").create({
      ...base,
      style: "Fine line",
      placement: "Forearm",
      size: "Small (5-10 cm)",
      timeframe: "Flexible",
      birthdate: "1999-12-31",
      acceptedTerms: true,
      referenceUrls: ["https://media.example.test/requests/1.jpg"],
      placementUrls: ["https://media.example.test/requests/2.jpg"],
    });
    const sent = mocks.create.mock.calls[0][0];
    expect(sent).toMatchObject({
      clientId: "client",
      artistId: "artist",
      birthdate: "1999-12-31",
      referenceUrls: ["https://media.example.test/requests/1.jpg"],
      placementUrls: ["https://media.example.test/requests/2.jpg"],
    });
    expect(sent.description).toBe(
      "Style: Fine line\nPlacement: Forearm\nSize: Small (5-10 cm)\nTimeframe: Flexible\n\nDescription:\nA small fern on the forearm"
    );
    expect(sent.description).not.toContain("https://");
  });

  it("takes a full 2000-character idea from a service, adding the service line itself", async () => {
    const idea = "x".repeat(2000);
    await as("client").create({
      ...base,
      description: idea,
      service: " Custom piece ",
    });
    const sent = mocks.create.mock.calls[0][0];
    expect(sent.description).toBe(
      `\nDescription:\n${idea}\nRequested service: Custom piece`
    );
  });

  it("refuses a service name past 255 characters", async () => {
    await expect(
      as("client").create({ ...base, service: "x".repeat(256) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("takes an older screen's input without terms or a date of birth", async () => {
    await as("client").create({ ...base, referenceUrls: [] });
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("refuses terms that were not accepted", async () => {
    await expect(
      as("client").create({ ...base, acceptedTerms: false })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("refuses an input past its limits before anything is read", async () => {
    const url = "https://media.example.test/requests/1.jpg";
    for (const input of [
      { ...base, description: "" },
      { ...base, description: "x".repeat(2001) },
      { ...base, subject: "x".repeat(256) },
      { ...base, size: "x".repeat(101) },
      { ...base, timeframe: "x".repeat(101) },
      { ...base, birthdate: "1999-12-31T00" },
      { ...base, referenceUrls: Array(11).fill(url) },
      { ...base, placementUrls: Array(11).fill(url) },
    ])
      await expect(as("client").create(input)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

describe("consultations.list", () => {
  it("reads everyone on the list in one lookup", async () => {
    mocks.list = [
      { id: 1, artistId: "artist", clientId: "mia" },
      { id: 2, artistId: "artist", clientId: "sam" },
      { id: 3, artistId: "artist", clientId: null },
    ];
    mocks.people.mockResolvedValue(
      new Map(
        ["artist", "mia", "sam"].map(id => [id, { id, name: id.toUpperCase() }])
      )
    );
    const rows = await as("artist", "artist").list({ status: "pending" });
    expect(mocks.people).toHaveBeenCalledTimes(1);
    expect(rows.map(r => [r.artist?.name, r.client?.name ?? null])).toEqual([
      ["ARTIST", "MIA"],
      ["ARTIST", "SAM"],
      ["ARTIST", null],
    ]);
  });

  it("never sends the artist's city, says which were quoted, and keeps the client's city", async () => {
    mocks.list = [
      { id: 1, artistId: "artist", clientId: "mia" },
      { id: 2, artistId: "artist", clientId: "mia" },
    ];
    mocks.people.mockResolvedValue(
      new Map([
        ["artist", { id: "artist", city: "Hobart" }],
        ["mia", { id: "mia", city: "Perth" }],
      ])
    );
    mocks.quoted.mockResolvedValueOnce(new Set([2]));
    const rows = await as("mia").list({});
    expect(
      rows.map(r => [r.artist?.city, r.client?.city, r.quotedSince])
    ).toEqual([
      [null, "Perth", false],
      [null, "Perth", true],
    ]);
  });
});

describe("what a refusal calls it", () => {
  it("is a request, never a consultation", async () => {
    const refusal = (run: Promise<unknown>) =>
      run.then(
        () => "",
        (error: Error) => error.message
      );
    mocks.conversation = { id: 4, artistId: "artist", clientId: "someone" };
    const said = [
      await refusal(as("stranger").update({ id: 1, viewed: 1 })),
      await refusal(as("artist").update({ id: 1, conversationId: 4 })),
    ];
    mocks.consultation = undefined;
    said.push(await refusal(as("artist").update({ id: 1, viewed: 1 })));
    for (const words of said) {
      expect(words).toMatch(/request/i);
      expect(words).not.toMatch(/consultation/i);
    }
  });
});
