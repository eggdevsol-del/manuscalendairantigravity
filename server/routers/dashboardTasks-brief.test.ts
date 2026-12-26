// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  conversation: undefined as any,
  summarise: vi.fn(),
  llm: vi.fn(),
}));
vi.mock("../db", () => ({
  getDb: async () => ({
    query: { conversations: { findFirst: async () => m.conversation } },
  }),
}));
vi.mock("../services/llmEnrichment", () => ({
  summariseConversationState: m.summarise,
}));
vi.mock("../_core/llm", () => ({ invokeLLM: m.llm }));
import { dashboardTasksRouter, taskBriefPrompt } from "./dashboardTasks";

describe("a brief about a conversation", () => {
  const brief = () =>
    dashboardTasksRouter
      .createCaller({ user: { id: "ana", role: "artist" } } as any)
      .getTaskBrief({
        taskType: "new_consultation",
        title: "Reply",
        context: "Waiting",
        clientName: null,
        conversationId: 7,
      });
  beforeEach(() => {
    vi.clearAllMocks();
    m.summarise.mockResolvedValue("They want a fern.");
  });
  it.each([
    ["another artist's", { id: 7, artistId: "ben", clientId: "cat" }],
    // an artist can be someone else's client: that is not theirs to summarise either
    ["one they are the client in", { id: 7, artistId: "ben", clientId: "ana" }],
    ["a missing", undefined],
  ])("is refused for %s conversation", async (_name, conversation) => {
    m.conversation = conversation;
    await expect(brief()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.summarise).not.toHaveBeenCalled();
    expect(m.llm).not.toHaveBeenCalled();
  });
  it("is given for their own", async () => {
    m.conversation = { id: 7, artistId: "ana", clientId: "cat" };
    expect(await brief()).toEqual({ brief: "They want a fern." });
  });
});

describe("what the AI is told about a task", () => {
  it("holds a first name at most, and no contact details", () => {
    const prompt = taskBriefPrompt({
      taskType: "new_consultation",
      title: "New request from Priya Nair",
      context: "Priya Nair, priya@example.test or 0412 345 678, wants a sleeve",
      clientName: "Priya Nair",
    });
    expect(prompt).toContain("Client: Priya\n");
    expect(prompt).toContain("wants a sleeve");
    expect(prompt).not.toMatch(/Nair|priya@|0412/);
  });
  it("works without a client", () => {
    expect(
      taskBriefPrompt({
        taskType: "admin",
        title: "Order needles",
        context: "Low",
        clientName: null,
      })
    ).toContain("Client: Unknown");
  });
});
