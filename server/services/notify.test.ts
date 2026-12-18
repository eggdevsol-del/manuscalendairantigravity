// @vitest-environment node
import { describe, expect, it } from "vitest";
import * as schema from "../../drizzle/schema";
import { formatWhen, postSystemMessage, queuePush, toInstant } from "./notify";
import { fakeDatabase } from "./whereTestKit";

const world = (blocks: { blockerId: string; blockedId: string }[] = []) =>
  fakeDatabase(
    {
      user_blocks: blocks,
      notification_outbox: [],
      messages: [],
      conversations: [
        { id: 12, artistId: "artist", clientId: "client", lastMessageAt: null },
      ],
    },
    schema
  );

const push = {
  toUserId: "client",
  fromUserId: "artist",
  title: "Forms to sign",
  body: "You have 1 form to sign.",
  url: "/projects/12?session=4&action=forms",
};

describe("queuePush", () => {
  it("queues one push_message row with the payload the outbox worker sends", async () => {
    const fake = world();
    expect(
      await queuePush(fake.db, { ...push, data: { appointmentId: 4 } })
    ).toBe(true);
    const rows = fake.tables.notification_outbox;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: "push_message",
      status: "pending",
    });
    expect(JSON.parse(rows[0].payloadJson)).toEqual({
      targetUserId: "client",
      title: "Forms to sign",
      body: "You have 1 form to sign.",
      url: "/projects/12?session=4&action=forms",
      data: { appointmentId: 4 },
    });
  });

  it("leaves out data when none is given, and refuses a push with no words", async () => {
    const fake = world();
    await queuePush(fake.db, push);
    expect(
      JSON.parse(fake.tables.notification_outbox[0].payloadJson)
    ).not.toHaveProperty("data");
    await expect(queuePush(fake.db, { ...push, body: "  " })).rejects.toThrow(
      "A push needs a recipient and a body."
    );
    expect(fake.tables.notification_outbox).toHaveLength(1);
  });

  it("queues nothing between two people when either has blocked the other", async () => {
    for (const block of [
      { blockerId: "client", blockedId: "artist" },
      { blockerId: "artist", blockedId: "client" },
    ]) {
      const fake = world([block]);
      expect(await queuePush(fake.db, push)).toBe(false);
      expect(fake.tables.notification_outbox).toHaveLength(0);
    }
    // a block between other people changes nothing
    const fake = world([{ blockerId: "client", blockedId: "someone" }]);
    expect(await queuePush(fake.db, push)).toBe(true);
  });
});

describe("postSystemMessage", () => {
  it("writes a system line with JSON metadata, moves the conversation and returns the id", async () => {
    const fake = world();
    const id = await postSystemMessage(fake.db, {
      conversationId: 12,
      senderId: "artist",
      text: " Reminder sent: 1 form to sign. ",
      metadata: { type: "forms_reminder", appointmentId: 4 },
    });
    expect(id).toBeGreaterThan(0);
    const [message] = fake.tables.messages;
    expect(message).toMatchObject({
      id,
      conversationId: 12,
      senderId: "artist",
      messageType: "system",
      content: "Reminder sent: 1 form to sign.",
    });
    expect(JSON.parse(message.metadata)).toEqual({
      type: "forms_reminder",
      appointmentId: 4,
    });
    expect(fake.tables.conversations[0].lastMessageAt).not.toBeNull();
  });
});

describe("inside the caller's transaction", () => {
  it("is rolled back with the caller's work, and kept when the work commits", async () => {
    const fake = world();
    await expect(
      fake.transaction(async tx => {
        await postSystemMessage(tx, {
          conversationId: 12,
          senderId: "artist",
          text: "Reminder sent.",
          metadata: { type: "forms_reminder" },
        });
        await queuePush(tx, push);
        throw new Error("the caller's later write failed");
      })
    ).rejects.toThrow("the caller's later write failed");
    expect(fake.tables.messages).toHaveLength(0);
    expect(fake.tables.notification_outbox).toHaveLength(0);

    await fake.transaction(async tx => {
      await postSystemMessage(tx, {
        conversationId: 12,
        senderId: "artist",
        text: "Reminder sent.",
        metadata: { type: "forms_reminder" },
      });
      return queuePush(tx, push);
    });
    expect(fake.tables.messages).toHaveLength(1);
    expect(fake.tables.notification_outbox).toHaveLength(1);
  });
});

describe("formatWhen", () => {
  // Monday 21 December 2026, 10:00 am in Brisbane; 11:00 am in Sydney (daylight saving)
  const start = "2026-12-21 00:00:00";

  it("writes a time on the clock of the zone given", () => {
    expect(formatWhen(start, "Australia/Brisbane")).toBe(
      "Mon 21 Dec, 10:00 am"
    );
    expect(formatWhen(start, "Australia/Sydney", "time")).toBe("11:00 am");
    expect(formatWhen(start, "Australia/Perth", "day")).toBe("Mon 21 Dec");
    expect(
      formatWhen(new Date("2026-12-21T05:30:00Z"), "Australia/Perth")
    ).toBe("Mon 21 Dec, 1:30 pm");
  });

  it("reads database times as UTC and falls back to the business zone", () => {
    expect(toInstant(start).toISOString()).toBe("2026-12-21T00:00:00.000Z");
    expect(toInstant("2026-12-21T10:00:00+10:00").toISOString()).toBe(
      "2026-12-21T00:00:00.000Z"
    );
    expect(formatWhen(start, "Not/AZone")).toBe("Mon 21 Dec, 10:00 am");
    expect(formatWhen(start, null, "time")).toBe("10:00 am");
    expect(() => formatWhen("not a time", "Australia/Brisbane")).toThrow(
      "That time could not be read."
    );
  });
});
