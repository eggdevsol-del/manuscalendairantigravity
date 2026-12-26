// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { fakeDatabase } from "./whereTestKit";

const m = vi.hoisted(() => ({ blocked: false }));
vi.mock("./safety", () => ({ messagingBlocked: async () => m.blocked }));
import {
  clientEmails,
  emailBooked,
  emailCancelled,
  emailIfUnread,
  emailMoved,
} from "./clientEmails";
import { createBalanceToken } from "./depositToken";

const at = (days: number, hour = "00") =>
  new Date(Date.now() + days * 86400000).toISOString().slice(0, 10) +
  ` ${hour}:00:00`;
const start = at(5);
const end = at(5, "03");
const sitting = (over = {}) => ({
  id: 1,
  artistId: "artist",
  clientId: "client",
  conversationId: 12,
  title: "Sleeve",
  startTime: start,
  endTime: end,
  timeZone: "Australia/Brisbane",
  status: "confirmed",
  remainingBalanceCents: 5000,
  ...over,
});
const client = {
  id: "client",
  name: "Sam Lee",
  email: "sam@example.com",
  loginMethod: "email",
  password: "x",
};
/** The fake reads no JSON conditions, so outbox lookups are answered here with every row. */
function world(over: Record<string, any[]> = {}) {
  const fake = fakeDatabase(
    {
      users: [client, { id: "artist", name: "Mia" }],
      artistSettings: [
        {
          id: 1,
          userId: "artist",
          businessName: "Fine\nLine",
          timeZone: "Australia/Brisbane",
        },
      ],
      appointments: [sitting()],
      notification_outbox: [],
      ...over,
    },
    schema
  );
  const select = fake.db.select;
  const db = {
    ...fake.db,
    select: (fields: any) => ({
      from: (table: unknown) => {
        if (table !== schema.notificationOutbox)
          return select(fields).from(table);
        const rows = [...fake.tables.notification_outbox].reverse();
        const chain: any = {
          where: () => chain,
          orderBy: () => chain,
          // queueEmail asks for one row by dedupe key, unread emails for the newest few
          limit: async (n: number) => (n === 1 ? [] : rows.slice(0, n)),
        };
        return chain;
      },
    }),
  } as any;
  return {
    db,
    outbox: () => fake.tables.notification_outbox,
    tables: fake.tables,
  };
}
const payload = (row: any) => JSON.parse(row.payloadJson);

beforeEach(() => {
  m.blocked = false;
  vi.stubEnv("RESEND_API_KEY", "test");
  vi.stubEnv("EMAIL_FROM", "Tattoi <hi@x.test>");
  vi.stubEnv("APP_URL", "https://app.example.test");
  vi.stubEnv("JWT_SECRET", "test-secret-for-this-file-only-0123456789");
});

describe("booking emails", () => {
  const ids = { appointmentIds: "1", depositCents: 10000 };
  it("give the sitting on its own clock, the deposit and one button", async () => {
    const mail = await clientEmails.booking_confirmed_email(world().db, ids);
    expect(mail!.subject).toBe("Your booking with Fine Line is confirmed");
    expect(mail!.body).toContain("Hi Sam,");
    expect(mail!.body).toMatch(
      /10:00 am to 1:00 pm\nAll times are Brisbane time/
    );
    expect(mail!.body).toContain("Deposit paid: A$100.00");
    expect(mail!.button!.url).toBe("https://app.example.test/bookings");
  });
  it("say nothing once cancelled, or once one has blocked the other", async () => {
    const { db } = world({ appointments: [sitting({ status: "cancelled" })] });
    expect(await clientEmails.booking_confirmed_email(db, ids)).toBeNull();
    m.blocked = true;
    expect(
      await clientEmails.booking_confirmed_email(world().db, ids)
    ).toBeNull();
  });
  it("give no link to someone who has never signed in", async () => {
    const { db } = world({
      users: [{ ...client, loginMethod: "imported", password: null }],
    });
    const mail = await clientEmails.booking_confirmed_email(db, ids);
    expect(mail!.button).toBeUndefined();
    expect(mail!.subject).toContain("Fine Line");
  });
  it("are queued with ids only, and not at all for a blocked pair or a personal reminder", async () => {
    const w = world();
    const booking = {
      artistId: "artist",
      clientId: "client",
      appointmentIds: [3, 1],
    };
    expect(await emailBooked(w.db, booking)).toBe("queued");
    expect(payload(w.outbox()[0])).toMatchObject({
      toUserId: "client",
      ids: { appointmentIds: "1,3" },
      dedupeKey: "booked-1",
    });
    expect(w.outbox()[0].payloadJson).not.toMatch(/@|Sam/);
    m.blocked = true;
    expect(await emailBooked(w.db, booking)).toBe("blocked");
    expect(await emailBooked(w.db, { ...booking, clientId: "artist" })).toBe(
      "no_address"
    );
    vi.stubEnv("RESEND_API_KEY", "");
    m.blocked = false;
    expect(await emailBooked(w.db, booking)).toBe("off");
    expect(w.outbox()).toHaveLength(1);
  });
});

describe("a moved sitting", () => {
  const utc = (s: string) => new Date(`${s.replace(" ", "T")}Z`);
  const move = {
    appointmentId: 1,
    artistId: "artist",
    clientId: "client",
    from: utc(at(3)),
    to: utc(start),
    end: utc(end),
  };
  it("is told with both times, unless it has moved again", async () => {
    const w = world();
    await emailMoved(w.db, move);
    const { ids } = payload(w.outbox()[0]);
    const mail = await clientEmails.sitting_moved_email(w.db, ids);
    expect(mail!.subject).toBe("Your sitting with Fine Line has moved");
    expect(mail!.body).toMatch(
      /Was: .+, 10:00 am\nNow: .+, 10:00 am to 1:00 pm/
    );
    const again = world({ appointments: [sitting({ startTime: at(6) })] });
    expect(await clientEmails.sitting_moved_email(again.db, ids)).toBeNull();
  });
  it("says only the finish changed when the start did not", async () => {
    const mail = await clientEmails.sitting_moved_email(world().db, {
      appointmentId: 1,
      from: +move.to,
      to: +move.to,
      end: +move.end,
    });
    expect(mail!.subject).toContain("new finish time");
    expect(mail!.body).not.toContain("Was:");
  });
});

describe("cancelled and refunded", () => {
  it("names the refund as on its way, never as done", async () => {
    const w = world({ appointments: [sitting({ status: "cancelled" })] });
    await emailCancelled(w.db, {
      artistId: "artist",
      clientId: "client",
      appointmentIds: [1],
      refund: { amountCents: 15000, currency: "aud" },
    });
    const mail = await clientEmails.sitting_cancelled_email(
      w.db,
      payload(w.outbox()[0]).ids
    );
    expect(mail!.body).toContain("A$150.00 is being refunded to your card.");
    expect(mail!.body).not.toMatch(/has been refunded/);
  });
  it("promises no refund when none was sent", async () => {
    const { db } = world({ appointments: [sitting({ status: "cancelled" })] });
    const mail = await clientEmails.sitting_cancelled_email(db, {
      appointmentIds: "1",
    });
    expect(mail!.body).not.toContain("being refunded");
  });
  it("tells of a refund and what is still booked", async () => {
    const mail = await clientEmails.payment_refunded_email(world().db, {
      refundId: "re_1",
      amountCents: 2000,
      appointmentIds: "1",
    });
    expect(mail!.body).toContain("A$20.00 is being refunded to your card.");
    expect(mail!.body).toContain("is still booked.");
  });
  it("explains a deposit that booked nothing", async () => {
    const { db } = world({
      sessionPlans: [
        {
          id: 5,
          artistId: "artist",
          clientId: "client",
          conversationId: 12,
          status: "refunded",
          source: "quote",
        },
      ],
    });
    const mail = await clientEmails.payment_refunded_email(db, {
      planId: 5,
      reason: "slot_taken",
    });
    expect(mail!.body).toContain(
      "taken just before your payment, so nothing was booked"
    );
  });
});

describe("a quote", () => {
  const plan = (over = {}) => ({
    id: 7,
    artistId: "artist",
    clientId: "client",
    conversationId: 12,
    messageId: null,
    status: "pending",
    projectName: "Fern",
    totalEstimateCents: 60000,
    depositTotalCents: 10000,
    expiresAt: null,
    ...over,
  });
  const quote = (over = {}) =>
    clientEmails.quote_ready_email(
      world({
        sessionPlans: [plan(over)],
        sessionPlanItems: [
          { id: 1, sessionPlanId: 7, sessionIndex: 1, startsAt: start },
        ],
      }).db,
      { planId: 7 }
    );
  it("gives dates, price and whether the dates are held", async () => {
    const mail = await quote();
    expect(mail!.subject).toBe("Fine Line sent you a quote");
    expect(mail!.body).toContain("Estimate: A$600.00");
    expect(mail!.body).toContain("These dates are not held");
    expect((await quote({ expiresAt: at(2) }))!.body).toContain(
      "held for you until"
    );
  });
  it("is not announced once withdrawn or lapsed", async () => {
    expect(await quote({ status: "withdrawn" })).toBeNull();
    expect(await quote({ expiresAt: at(-1) })).toBeNull();
  });
});

describe("an extra charge", () => {
  const charge = (metadata: object, over = {}) =>
    clientEmails.extra_charge_email(
      world({
        appointments: [sitting(over)],
        messages: [
          { id: 9, conversationId: 12, metadata: JSON.stringify(metadata) },
        ],
      }).db,
      { messageId: 9, appointmentId: 1, amountCents: 5000 }
    );
  it("links to the payment page only with this sitting's own token", async () => {
    const url = (id: number) =>
      `https://evil.test/balance/1?token=${createBalanceToken(id)}`;
    const mail = await charge({
      sittingTitle: "Touch up",
      checkoutUrl: url(1),
    });
    expect(mail!.button!.url).toMatch(
      /^https:\/\/app\.example\.test\/balance\/1\?token=/
    );
    expect(mail!.body).toContain("For: Touch up");
    for (const checkoutUrl of [url(2), "https://evil.test/pay", undefined])
      expect((await charge({ checkoutUrl }))!.button!.url).toBe(
        "https://app.example.test/chat/12"
      );
  });
  it("is dropped once paid", async () => {
    expect(await charge({}, { remainingBalanceCents: 0 })).toBeNull();
  });
});

describe("unread messages", () => {
  const message = (id: number, readBy: string[] | null = null) => ({
    id,
    conversationId: 12,
    senderId: "artist",
    readBy: readBy && JSON.stringify(readBy),
  });
  const conversations = [{ id: 12, artistId: "artist", clientId: "client" }];
  const send = (w: ReturnType<typeof world>, messageId: number) =>
    emailIfUnread(w.db, {
      messageId,
      conversationId: 12,
      artistId: "artist",
      clientId: "client",
    });

  it("sends one email for five quick messages, 15 minutes later, with no message text", async () => {
    const w = world({
      conversations,
      messages: [1, 2, 3, 4, 5].map(id => ({
        ...message(id),
        content: "secret words",
      })),
    });
    const before = Date.now();
    for (const id of [1, 2, 3, 4, 5]) await send(w, id);
    expect(w.outbox()).toHaveLength(1);
    const due = Date.parse(`${w.outbox()[0].nextAttemptAt.replace(" ", "T")}Z`);
    expect(due - before).toBeGreaterThan(14 * 60000);
    const mail = await clientEmails.unread_messages_email(w.db, {
      conversationId: 12,
      messageId: 1,
    });
    expect(mail!.subject).toBe("Fine Line sent you a message");
    expect(JSON.stringify(mail)).not.toContain("secret");
  });
  it("sends none once read, and starts again with the next message", async () => {
    const w = world({ conversations, messages: [message(1), message(2)] });
    await send(w, 1);
    w.tables.messages[0].readBy = '["client"]';
    expect(
      await clientEmails.unread_messages_email(w.db, {
        conversationId: 12,
        messageId: 1,
      })
    ).toBeNull();
    expect(await send(w, 2)).toBe("queued");
  });
  it("sends one when two messages at the same moment each queued one", async () => {
    const w = world({ conversations, messages: [message(1), message(2)] });
    const row = (id: number) => ({
      id,
      eventType: "unread_messages_email",
      status: "pending",
      attemptCount: 0,
      payloadJson: JSON.stringify({
        ids: { conversationId: 12, messageId: id },
        sendBefore: new Date(Date.now() + 60000).toISOString(),
      }),
    });
    w.outbox().push(row(1), row(2));
    const build = (messageId: number) =>
      clientEmails.unread_messages_email(w.db, {
        conversationId: 12,
        messageId,
      });
    expect(await build(1)).not.toBeNull();
    expect(await build(2)).toBeNull();
  });
});

it("offers a time only while it is still offered", async () => {
  const entry = {
    id: 3,
    artistId: "artist",
    clientId: "client",
    conversationId: 12,
    status: "offered",
    offerGroupId: "g",
    startsAt: start,
    expiresAt: at(1),
  };
  const build = (over = {}) =>
    clientEmails.time_offered_email(
      world({ waitlist_entries: [{ ...entry, ...over }] }).db,
      { entryId: 3, offerGroupId: "g" }
    );
  expect((await build())!.button!.url).toContain("/waitlist");
  const slot = await build({ source: "slot_offer" });
  expect(slot!.body).not.toContain("waitlist");
  expect(slot!.button!.url).toContain("/chat/12");
  expect(await build({ status: "accepted" })).toBeNull();
  expect(await build({ offerGroupId: "later" })).toBeNull();
});

it("sends a safety report's details to support, promising no time", async () => {
  vi.stubEnv("SUPPORT_EMAIL", "support@example.test");
  const { db } = world({
    user_reports: [
      {
        id: 71,
        status: "open",
        reason: "scam",
        reporterId: "client",
        conversationId: 9,
      },
    ],
  });
  const mail = await clientEmails.safety_report_email(db, { reportId: 71 });
  expect(mail).toMatchObject({ to: "support@example.test" });
  expect(mail!.subject).toContain("#71");
  expect(mail!.body).toContain("Conversation: 9");
  expect(mail!.body).not.toContain("24 hours");
});
