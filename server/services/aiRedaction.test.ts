// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../_core/llm", () => ({ invokeLLM: invoke }));
import { withoutContactDetails } from "./aiRedaction";
import { summaryPrompt } from "./conversationSummary";
import {
  compileDesignBrief,
  generatePersonalisedMessage,
  generateProjectName,
  summariseConversationState,
} from "./llmEnrichment";

describe("withoutContactDetails", () => {
  it.each([
    ["call 0412 345 678", "call [number]"],
    ["call 0412.345.678", "call [number]"],
    ["call (07) 3123 4567 ok", "call [number] ok"],
    ["+64 21 123 4567", "[number]"],
    ["mia.lind@example.com please", "[email] please"],
    ["see https://a.co/x?y=1 now", "see [link] now"],
    ["it's on instagram.com/ada.ink", "it's on [link]"],
    ["my site is ada-ink.com.au", "my site is [link]"],
    ["I'm @ada.ink there", "I'm [social name] there"],
    ["come to 12 wallaby road, west end", "come to [address], west end"],
    ["Unit 4/18 Boundary St please", "Unit [address] please"],
  ])("%s", (typed, sent) => {
    expect(withoutContactDetails(typed)).toBe(sent);
  });
  it.each([
    "A 12 cm fern on my left forearm, 2 or 3 sessions",
    "3 roses all the way down, close to the elbow",
    "Budget 1200, maybe 1500",
    "Something like a koi. Love it.",
  ])("leaves the tattoo alone: %s", text => {
    expect(withoutContactDetails(text)).toBe(text);
  });
});

describe("the client card's summary", () => {
  it("cleans every field of the request, not only the description", () => {
    const typed = "arm, ring 0412 345 678 or a@b.co";
    const prompt = summaryPrompt({
      firstName: "Mia",
      request: {
        style: typed,
        size: typed,
        placement: typed,
        description: typed,
      },
      transcript: "",
    });
    expect(prompt).not.toMatch(/0412|a@b/);
    expect(prompt).toContain("Placement: arm, ring [number] or [email]");
  });
});

const ARTIST = "user_artist_9f3";
const CLIENT = "user_client_7a1";
const typed =
  "A fern sleeve. I'm at 12 Wallaby Road, 0412 345 678, mia@example.com, www.mia.com/ref";
const PRIVATE = [
  ARTIST,
  CLIENT,
  "0412",
  "mia@example.com",
  "mia.com",
  "Wallaby",
  "062-000",
];
const message = (over: Record<string, unknown>) => ({
  id: 1,
  senderId: CLIENT,
  content: typed,
  messageType: "text",
  metadata: null,
  createdAt: "2026-12-01 10:00:00",
  ...over,
});
function database(brief: unknown = null) {
  const rows = [
    message({ id: 4, senderId: ARTIST, content: "BSB: 062-000 Account: 12" }),
    message({
      id: 3,
      messageType: "image",
      content: `/files/${CLIENT}/arm.jpg`,
    }),
    message({ id: 2, senderId: ARTIST, content: "Ferns it is" }),
    message({ id: 1 }),
  ];
  return {
    query: {
      messages: { findMany: async () => rows },
      designBriefs: { findFirst: async () => brief },
      conversations: { findFirst: async () => null },
      messageTags: {
        findMany: async () => [{ tag: "concept", message: rows[3] }],
      },
    },
    insert: () => ({ values: async () => undefined }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  } as any;
}
const sent = () => JSON.stringify(invoke.mock.calls[0][0].messages);
beforeEach(() =>
  invoke
    .mockReset()
    .mockResolvedValue({ choices: [{ message: { content: "Fern sleeve" } }] })
);

describe("what is sent to the AI provider", () => {
  it("names a project without contact details or user ids", async () => {
    const brief = {
      id: 1,
      briefText: `Fern. ${typed}`,
      conversationSummary: typed,
    };
    expect(await generateProjectName(database(brief), 12)).toBe("Fern sleeve");
    for (const word of PRIVATE) expect(sent()).not.toContain(word);
    expect(sent()).toContain("Person 1: A fern sleeve.");
    expect(sent()).toContain("Person 2: Ferns it is");
  });
  it("keeps them out of briefs, summaries and drafts too", async () => {
    await compileDesignBrief(database(), 12, ARTIST);
    for (const word of PRIVATE) expect(sent()).not.toContain(word);
    invoke.mockClear();
    await summariseConversationState(database(), 12, ARTIST);
    expect(sent()).toContain("Client: A fern sleeve.");
    for (const word of PRIVATE) expect(sent()).not.toContain(word);
    invoke.mockClear();
    await generatePersonalisedMessage(
      database({ briefText: typed }),
      12,
      ARTIST,
      "sms",
      "Mia Lind",
      "Call 0412 345 678"
    );
    expect(sent()).toContain("Client name: Mia\\n");
    expect(sent()).not.toContain("Lind");
    for (const word of PRIVATE) expect(sent()).not.toContain(word);
  });
  it("asks nothing when only cards and bank details were sent", async () => {
    const db = database();
    db.query.messages.findMany = async () => [
      message({ content: "BSB: 062-000 Account: 12" }),
    ];
    expect(await generateProjectName(db, 12)).toBe("Tattoo project");
    expect(invoke).not.toHaveBeenCalled();
  });
});
