// @vitest-environment node
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* The database is a small model of the rows this service touches: the candidate list the query
   returns, and each sitting's reminderSent, retry time, start and amount owing, which the conditional
   UPDATEs change the way MySQL would (the claim only from 0 or NULL once any retry time has passed, the
   settle only from 2). */
type Row = {
  reminderSent: number | null;
  remaining: number;
  startTime: string;
  retryAt: string | null;
};
const mocks = vi.hoisted(() => ({
  candidates: [] as any[],
  rows: new Map<number, Row>(),
  /** The run's "now" as the database writes it, for the retry condition. */
  now: "",
  client: null as any,
  /** The artist's payment_method_settings row. */
  methods: null as any,
  email: vi.fn(),
  sms: vi.fn(),
  push: vi.fn(),
  writes: [] as { id: number; reminderSent: number; changed: number }[],
  where: null as unknown,
  smsAvailable: true,
  /** The two people of a block, when there is one. */
  blocked: [] as string[],
  /** Runs between the claim and the sends, to model something happening meanwhile. */
  between: null as null | (() => void),
  Uncertain: class UncertainSmsError extends Error {},
}));
vi.mock("./core", () => ({
  getDb: async () => ({
    select: () => ({
      from: () => ({
        leftJoin: () => ({
          where: (where: unknown) => {
            mocks.where = where;
            return { orderBy: async () => mocks.candidates };
          },
        }),
        where: () => ({
          limit: async () => {
            const row = mocks.rows.get(mocks.candidates[0]?.id);
            return row
              ? [
                  {
                    reminderSent: row.reminderSent,
                    remainingBalanceCents: row.remaining,
                    startTime: row.startTime,
                  },
                ]
              : [];
          },
        }),
      }),
    }),
    query: {
      users: {
        findFirst: async () => mocks.client,
      },
      paymentMethodSettings: { findFirst: async () => mocks.methods },
    },
    update: () => ({
      set: (value: {
        reminderSent: number;
        balanceReminderRetryAt?: string | null;
      }) => ({
        where: async () => {
          // every update in this service is for the one sitting under test
          const id = mocks.candidates[0]?.id;
          const row = mocks.rows.get(id);
          let changed = 0;
          if (row) {
            const from = row.reminderSent ?? 0;
            const allowed =
              value.reminderSent === 2
                ? from === 0 && (!row.retryAt || row.retryAt <= mocks.now)
                : from === 2;
            if (allowed) {
              row.reminderSent = value.reminderSent;
              if ("balanceReminderRetryAt" in value)
                row.retryAt = value.balanceReminderRetryAt ?? null;
              changed = 1;
            }
          }
          mocks.writes.push({ id, reminderSent: value.reminderSent, changed });
          if (value.reminderSent === 2 && changed && mocks.between)
            mocks.between();
          return [{ affectedRows: changed }];
        },
      }),
    }),
  }),
}));
vi.mock("./depositToken", () => ({ createBalanceToken: () => "tok" }));
vi.mock("./email", () => ({ sendEmail: mocks.email }));
vi.mock("./offerDelivery", () => ({
  deliveryAvailability: () => ({ smsAvailable: mocks.smsAvailable }),
  sendOfferSms: mocks.sms,
  UncertainSmsError: mocks.Uncertain,
}));
vi.mock("./pushService", () => ({ sendPushNotification: mocks.push }));
vi.mock("./safety", () => ({
  messagingBlocked: async (_db: unknown, a: string, b: string) =>
    mocks.blocked.includes(a) && mocks.blocked.includes(b),
}));
import {
  balanceReminderDue,
  balanceReminderMessage,
  sendMorningBalanceReminders as runAt,
} from "./balanceReminder";

/** One run of the job at `now`, with the database's clock set to match. */
const sendMorningBalanceReminders = (now: Date) => {
  mocks.now = now.toISOString().slice(0, 19).replace("T", " ");
  return runAt(now);
};

const booking = {
  id: 9,
  clientId: "c1",
  artistId: "a1",
  // 10:00 am Brisbane on Tue 1 Dec
  startTime: "2026-12-01 00:00:00",
  timeZone: "Australia/Brisbane",
  remainingBalanceCents: 150000,
  reminderHour: 7,
  businessName: "Rory Vale Tattoo",
  stripeConnectAccountId: "acct_1" as string | null,
};
/** 7:00 am Brisbane on the day */
const MORNING = new Date("2026-11-30T21:00:00Z");

/** The sitting under test as the query lists it and as its row stands. */
const setSitting = (over: Partial<typeof booking> = {}) => {
  const sitting = { ...booking, ...over };
  mocks.candidates = [sitting];
  mocks.rows = new Map([
    [
      sitting.id,
      {
        reminderSent: 0,
        remaining: sitting.remainingBalanceCents,
        startTime: sitting.startTime,
        retryAt: null,
      },
    ],
  ]);
};

const sentCount = () =>
  mocks.writes.filter(w => w.reminderSent === 1 && w.changed).length;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RESEND_API_KEY = "k";
  process.env.EMAIL_FROM = "hello@example.test";
  process.env.APP_URL = "https://app.example.test/";
  setSitting();
  mocks.writes = [];
  mocks.where = null;
  mocks.between = null;
  mocks.client = {
    id: "c1",
    name: "Mia Chen",
    email: "mia@example.test",
    phone: "+61412345678",
  };
  mocks.smsAvailable = true;
  mocks.methods = { stripeEnabled: 1 };
  delete process.env.IVORY_OFFERS_ENABLED;
  mocks.email.mockResolvedValue(undefined);
  mocks.sms.mockResolvedValue(undefined);
  mocks.push.mockResolvedValue({ success: true, results: [] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("balance reminders", () => {
  it("claims the sitting, sends the payment link by email, SMS and push, then records it", async () => {
    const [r] = await sendMorningBalanceReminders(MORNING);
    expect(r).toMatchObject({ sent: true, channels: ["email", "sms", "push"] });
    const mail = mocks.email.mock.calls[0][0];
    expect(mail.to).toBe("mia@example.test");
    expect(mail.body).toContain("https://app.example.test/balance/9?token=tok");
    // the full card charge on every channel, never the balance without its fee
    const full = "A$1,551.00, including the A$51.00 booking fee";
    expect(mail.body).toContain(full);
    expect(mocks.sms.mock.calls[0][1]).toContain(full);
    expect(mocks.push.mock.calls[0][1]).toMatchObject({
      body: `Your balance by card is ${full}. Tap to pay securely.`,
      // a retry never reaches the same phone twice
      dedupeKey: "balance-reminder-9-20261201000000",
    });
    expect(mail.body).toContain("10:00 AM");
    expect(mail.subject).toBe("Your sitting with Rory Vale Tattoo is today");
    // the key carries the start, so a sitting moved to a new time is a new email
    expect(mocks.email.mock.calls[0][1]).toBe(
      "balance-reminder-9-20261201000000"
    );
    expect(mocks.writes.map(w => w.reminderSent)).toEqual([2, 1]);
    expect(mocks.rows.get(9)!.reminderSent).toBe(1);
  });

  it("still counts as sent when one channel fails", async () => {
    mocks.email.mockRejectedValue(new Error("down"));
    mocks.push.mockResolvedValue({ success: false, results: [] });
    const [r] = await sendMorningBalanceReminders(MORNING);
    expect(r).toMatchObject({ sent: true, channels: ["sms"] });
    expect(mocks.rows.get(9)!.reminderSent).toBe(1);
  });

  it("puts the claim back when nothing gets through, and tries again an hour later, not every tick", async () => {
    mocks.client = { id: "c1", name: "Mia Chen", email: null, phone: null };
    mocks.push.mockResolvedValue({ success: false, results: [] });
    const [r] = await sendMorningBalanceReminders(MORNING);
    expect(r.sent).toBe(false);
    expect(r.error).toBeTruthy();
    expect(mocks.rows.get(9)!.reminderSent).toBe(0);
    expect(
      await sendMorningBalanceReminders(new Date(+MORNING + 5 * 60000))
    ).toEqual([]);
    expect(mocks.push).toHaveBeenCalledTimes(1);
    mocks.push.mockResolvedValue({ success: true, results: [] });
    const [later] = await sendMorningBalanceReminders(
      new Date(+MORNING + 60 * 60000)
    );
    expect(later).toMatchObject({ sent: true, channels: ["push"] });
    expect(mocks.rows.get(9)!.reminderSent).toBe(1);
  });

  it("sends the amount owed after the claim, not the one first read", async () => {
    mocks.rows.get(9)!.remaining = 40000;
    const [r] = await sendMorningBalanceReminders(MORNING);
    expect(r.remainingBalanceCents).toBe(40000);
    expect(mocks.email.mock.calls[0][0].body).toContain("A$413.60");
  });

  it("words the message with the first name, amount and link", () => {
    const m = balanceReminderMessage({
      clientName: "Mia Chen",
      artistName: "Rory",
      when: "today at 10:00 AM",
      remainingCents: 5000,
      byCard: true,
      link: "https://x.test/b",
    });
    expect(m.short).toBe(
      "Hi Mia, your sitting with Rory is today at 10:00 AM. Your balance by card is A$55.00, including the A$5.00 booking fee. Pay securely: https://x.test/b"
    );
  });
});

describe("an artist who takes no card payments", () => {
  const texts = () => [
    mocks.email.mock.calls[0][0].body,
    mocks.sms.mock.calls[0][1],
    mocks.push.mock.calls[0][1].body,
  ];

  it.each([
    ["card is switched off", { stripeEnabled: 0, cashEnabled: 1 }, "acct_1"],
    ["no payment settings are saved", undefined, "acct_1"],
    ["no Stripe account is connected", { stripeEnabled: 1 }, null],
  ])(
    "names the balance with no booking fee when %s",
    async (_why, methods, account) => {
      setSitting({ stripeConnectAccountId: account });
      mocks.methods = methods;
      await sendMorningBalanceReminders(MORNING);
      for (const text of texts()) {
        expect(text).toContain("A$1,500.00 is due on the day.");
        expect(text).not.toMatch(/booking fee|by card/);
      }
    }
  );

  it("offers card whenever offers are on, as the balance page does", async () => {
    process.env.IVORY_OFFERS_ENABLED = "true";
    mocks.methods = undefined;
    await sendMorningBalanceReminders(MORNING);
    delete process.env.IVORY_OFFERS_ENABLED;
    for (const text of texts()) expect(text).toContain("A$1,551.00");
  });
});

describe("the artist's switch", () => {
  it("only reads sittings of artists whose balance link is on (or never saved settings), not yet reminded", async () => {
    await sendMorningBalanceReminders(MORNING);
    const { sql, params } = new MySqlDialect().sqlToQuery(mocks.where as SQL);
    expect(sql).toContain(
      "(`artistSettings`.`sendAutomatedReminders` is null or `artistSettings`.`sendAutomatedReminders` = ?)"
    );
    expect(sql).toContain(
      "(`appointments`.`reminderSent` is null or `appointments`.`reminderSent` = ?)"
    );
    expect(params).toEqual(expect.arrayContaining([1, 0]));
    expect(sql).toContain("`appointments`.`status` = ?");
    expect(params).toEqual(
      expect.arrayContaining(["deposit_paid", "confirmed"])
    );
  });

  it("an artist who turned it off is never read, so nothing is claimed or sent", async () => {
    mocks.candidates = []; // the query leaves them out
    expect(await sendMorningBalanceReminders(MORNING)).toEqual([]);
    expect(mocks.writes).toEqual([]);
    expect(mocks.email).not.toHaveBeenCalled();
  });
});

describe("the local morning of the sitting", () => {
  it("waits for 7 am on the sitting's own clock in Perth", async () => {
    // 10:00 am Wed 10 Mar in Perth (UTC+8)
    setSitting({
      startTime: "2027-03-10 02:00:00",
      timeZone: "Australia/Perth",
    });
    // 21:00 UTC, the old trigger, is only 5 am in Perth
    expect(
      await sendMorningBalanceReminders(new Date("2027-03-09T21:00:00Z"))
    ).toEqual([]);
    expect(
      await sendMorningBalanceReminders(new Date("2027-03-09T22:55:00Z"))
    ).toEqual([]);
    const [r] = await sendMorningBalanceReminders(
      new Date("2027-03-09T23:00:00Z")
    );
    expect(r.sent).toBe(true);
    expect(mocks.email.mock.calls[0][0].body).toContain("today at 10:00 AM");
  });

  it("goes out at 7 am in Auckland, hours before Brisbane's morning", async () => {
    // 10:00 am Wed 10 Mar in Auckland (NZDT, UTC+13)
    setSitting({
      startTime: "2027-03-09 21:00:00",
      timeZone: "Pacific/Auckland",
    });
    expect(
      await sendMorningBalanceReminders(new Date("2027-03-09T17:55:00Z"))
    ).toEqual([]);
    const [r] = await sendMorningBalanceReminders(
      new Date("2027-03-09T18:00:00Z")
    );
    expect(r.sent).toBe(true);
  });

  it("is never sent the day before, even when the sitting is less than a day away", () => {
    // 9:00 am Thu 11 Mar in Auckland, read at 1 pm on Wed 10 Mar there
    expect(
      balanceReminderDue(
        new Date("2027-03-10T00:00:00Z"),
        "2027-03-10 20:00:00",
        "Pacific/Auckland",
        7
      )
    ).toBe(false);
    // and on the day it is
    expect(
      balanceReminderDue(
        new Date("2027-03-10T18:00:00Z"),
        "2027-03-10 20:00:00",
        "Pacific/Auckland",
        7
      )
    ).toBe(true);
  });

  it("follows the artist's own hour, and the default 7 am when none is stored", () => {
    const start = "2026-12-01 03:00:00"; // 1 pm Brisbane, well after either hour
    const at8 = new Date("2026-11-30T22:00:00Z");
    expect(balanceReminderDue(at8, start, "Australia/Brisbane", 9)).toBe(false);
    expect(balanceReminderDue(at8, start, "Australia/Brisbane", 8)).toBe(true);
    expect(balanceReminderDue(MORNING, start, "Australia/Brisbane", null)).toBe(
      true
    );
    expect(
      balanceReminderDue(
        new Date("2026-11-30T20:55:00Z"),
        start,
        "Australia/Brisbane",
        null
      )
    ).toBe(false);
  });

  it("a sitting before the artist's hour gets it from 7 am, not never: 9 am hour, 9 am sitting in Perth", async () => {
    // 9:00 am Wed 10 Mar in Perth (UTC+8)
    setSitting({
      startTime: "2027-03-10 01:00:00",
      timeZone: "Australia/Perth",
      reminderHour: 9,
    });
    // 6:55 am Perth
    expect(
      await sendMorningBalanceReminders(new Date("2027-03-09T22:55:00Z"))
    ).toEqual([]);
    // 7:00 am Perth
    const [r] = await sendMorningBalanceReminders(
      new Date("2027-03-09T23:00:00Z")
    );
    expect(r.sent).toBe(true);
    expect(mocks.email.mock.calls[0][0].body).toContain("today at 9:00 AM");
  });

  it("the same in Auckland: 9 am hour, 9 am sitting, reminded at 7 am there", () => {
    // 9:00 am Wed 10 Mar in Auckland (NZDT, UTC+13)
    const start = "2027-03-09 20:00:00";
    expect(
      balanceReminderDue(
        new Date("2027-03-09T17:55:00Z"),
        start,
        "Pacific/Auckland",
        9
      )
    ).toBe(false);
    expect(
      balanceReminderDue(
        new Date("2027-03-09T18:00:00Z"),
        start,
        "Pacific/Auckland",
        9
      )
    ).toBe(true);
  });

  it("a later hour sends early sittings two hours ahead, but never before 7 am", () => {
    const brisbane = "Australia/Brisbane";
    // 10 am hour, 9 am sitting (Tue 1 Dec): from 7 am
    const nine = "2026-11-30 23:00:00";
    expect(
      balanceReminderDue(new Date("2026-11-30T20:55:00Z"), nine, brisbane, 10)
    ).toBe(false);
    expect(
      balanceReminderDue(new Date("2026-11-30T21:00:00Z"), nine, brisbane, 10)
    ).toBe(true);
    // 12 pm hour, 11 am sitting: from 9 am, two hours ahead
    const eleven = "2026-12-01 01:00:00";
    expect(
      balanceReminderDue(new Date("2026-11-30T22:55:00Z"), eleven, brisbane, 12)
    ).toBe(false);
    expect(
      balanceReminderDue(new Date("2026-11-30T23:00:00Z"), eleven, brisbane, 12)
    ).toBe(true);
    // the default 7 am keeps a 7:30 sitting at 7 am, not 5 am
    const sevenThirty = "2026-11-30 21:30:00";
    expect(
      balanceReminderDue(
        new Date("2026-11-30T19:00:00Z"),
        sevenThirty,
        brisbane,
        null
      )
    ).toBe(false);
    expect(
      balanceReminderDue(
        new Date("2026-11-30T21:00:00Z"),
        sevenThirty,
        brisbane,
        null
      )
    ).toBe(true);
    // an artist who chose 5 am still gets 5 am
    expect(
      balanceReminderDue(new Date("2026-11-30T19:00:00Z"), nine, brisbane, 5)
    ).toBe(true);
  });

  it("a sitting that has started is not reminded", () => {
    expect(
      balanceReminderDue(
        new Date("2026-12-01T00:00:01Z"),
        "2026-12-01 00:00:00",
        "Australia/Brisbane",
        7
      )
    ).toBe(false);
  });
});

describe("once only", () => {
  it("the claim stops a second sender reading the same sitting", async () => {
    const [first, second] = await Promise.all([
      sendMorningBalanceReminders(MORNING),
      sendMorningBalanceReminders(MORNING),
    ]);
    expect([...first, ...second]).toHaveLength(1);
    expect(mocks.email).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(sentCount()).toBe(1);
  });

  it("a later run leaves a reminded sitting alone", async () => {
    await sendMorningBalanceReminders(MORNING);
    // the query reads it again only if reminderSent were 0; even if it did, the claim refuses
    expect(
      await sendMorningBalanceReminders(new Date(+MORNING + 5 * 60000))
    ).toEqual([]);
    expect(mocks.email).toHaveBeenCalledTimes(1);
  });

  it("a sitting moved after its reminder (reminderSent back to 0) is reminded again for its new time", async () => {
    await sendMorningBalanceReminders(MORNING);
    // updateAppointment moves it to 3 pm and puts reminderSent back to 0
    mocks.rows.get(9)!.reminderSent = 0;
    mocks.rows.get(9)!.startTime = "2026-12-01 05:00:00";
    mocks.candidates = [{ ...booking, startTime: "2026-12-01 05:00:00" }];
    const [r] = await sendMorningBalanceReminders(
      new Date(+MORNING + 2 * 60 * 60000)
    );
    expect(r.sent).toBe(true);
    expect(mocks.email).toHaveBeenCalledTimes(2);
    expect(mocks.email.mock.calls[1][0].body).toContain("today at 3:00 PM");
    expect(mocks.email.mock.calls[1][1]).toBe(
      "balance-reminder-9-20261201050000"
    );
  });

  it("a move while it is being sent keeps the 0, so the new time is reminded too", async () => {
    mocks.email.mockImplementation(async () => {
      // updateAppointment, meanwhile
      mocks.rows.get(9)!.reminderSent = 0;
      mocks.rows.get(9)!.startTime = "2026-12-02 00:00:00";
    });
    const [r] = await sendMorningBalanceReminders(MORNING);
    expect(r.sent).toBe(true);
    // the settle to 1 found the row no longer at 2 and changed nothing
    expect(mocks.writes.at(-1)).toMatchObject({ reminderSent: 1, changed: 0 });
    expect(mocks.rows.get(9)!.reminderSent).toBe(0);
  });

  it("a move between the claim and the read sends nothing, not the new time as today", async () => {
    // claimed for 10 am today; the artist accepts a move to 10 am tomorrow a moment later
    mocks.between = () => {
      mocks.rows.get(9)!.reminderSent = 0;
      mocks.rows.get(9)!.startTime = "2026-12-02 00:00:00";
    };
    const [r] = await sendMorningBalanceReminders(MORNING);
    expect(r.sent).toBe(false);
    expect(mocks.email).not.toHaveBeenCalled();
    expect(mocks.sms).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    // the move's 0 stands, with no retry wait, so tomorrow's morning reminds it with tomorrow's key
    expect(mocks.writes.at(-1)).toMatchObject({ reminderSent: 0, changed: 0 });
    expect(mocks.rows.get(9)).toMatchObject({ reminderSent: 0, retryAt: null });
  });

  it("a start changed under the claim without a reset is put back to 0 to be reminded for its new time", async () => {
    mocks.between = () => {
      mocks.rows.get(9)!.startTime = "2026-12-01 05:00:00";
    };
    const [r] = await sendMorningBalanceReminders(MORNING);
    expect(r.sent).toBe(false);
    expect(mocks.email).not.toHaveBeenCalled();
    expect(mocks.rows.get(9)).toMatchObject({ reminderSent: 0, retryAt: null });
  });
});

describe("a text whose delivery is unknown", () => {
  it("counts as sent and is never repeated, even when nothing else got through", async () => {
    // a client reachable only by text
    mocks.client = {
      id: "c1",
      name: "Mia Chen",
      email: null,
      phone: "+61412345678",
    };
    mocks.sms.mockRejectedValue(
      new mocks.Uncertain("SMS provider response is uncertain.")
    );
    mocks.push.mockResolvedValue({ success: false, results: [] });
    const [r] = await sendMorningBalanceReminders(MORNING);
    expect(r.sent).toBe(false);
    expect(mocks.rows.get(9)).toMatchObject({ reminderSent: 1, retryAt: null });
    // an hour later, and later still, no second text
    expect(
      await sendMorningBalanceReminders(new Date(+MORNING + 60 * 60000))
    ).toEqual([]);
    expect(
      await sendMorningBalanceReminders(new Date(+MORNING + 2 * 60 * 60000))
    ).toEqual([]);
    expect(mocks.sms).toHaveBeenCalledTimes(1);
  });

  it("a text the provider plainly refused is still tried again an hour later", async () => {
    mocks.client = {
      id: "c1",
      name: "Mia Chen",
      email: null,
      phone: "+61412345678",
    };
    mocks.sms.mockRejectedValueOnce(new Error("SMS provider rejected it."));
    mocks.push.mockResolvedValue({ success: false, results: [] });
    await sendMorningBalanceReminders(MORNING);
    expect(mocks.rows.get(9)!.reminderSent).toBe(0);
    const [later] = await sendMorningBalanceReminders(
      new Date(+MORNING + 60 * 60000)
    );
    expect(later).toMatchObject({ sent: true, channels: ["sms"] });
    expect(mocks.sms).toHaveBeenCalledTimes(2);
  });
});

describe("retry spacing is kept in the database", () => {
  it("a failed try stores its next time, which every instance's query and claim honour", async () => {
    mocks.client = { id: "c1", name: "Mia Chen", email: null, phone: null };
    mocks.push.mockResolvedValue({ success: false, results: [] });
    await sendMorningBalanceReminders(MORNING);
    expect(mocks.rows.get(9)!.retryAt).toBe("2026-11-30 22:00:00");
    const { sql } = new MySqlDialect().sqlToQuery(mocks.where as SQL);
    expect(sql).toContain(
      "(`appointments`.`balanceReminderRetryAt` is null or `appointments`.`balanceReminderRetryAt` <= ?)"
    );
    // another instance, with nothing in its memory, still cannot claim it before then
    mocks.push.mockResolvedValue({ success: true, results: [] });
    expect(
      await sendMorningBalanceReminders(new Date(+MORNING + 30 * 60000))
    ).toEqual([]);
    expect(mocks.writes.at(-1)).toMatchObject({ reminderSent: 2, changed: 0 });
    const [later] = await sendMorningBalanceReminders(
      new Date(+MORNING + 60 * 60000)
    );
    expect(later.sent).toBe(true);
    expect(mocks.rows.get(9)).toMatchObject({ reminderSent: 1, retryAt: null });
  });
});

describe("a block between the two people", () => {
  it("sends no reminder by any way, and sends it once they unblock", async () => {
    setSitting();
    mocks.client = { id: "c1", name: "Hana", email: null, phone: null };
    mocks.push.mockResolvedValue({ success: true });
    for (const send of [mocks.email, mocks.sms, mocks.push]) send.mockClear();
    mocks.blocked = ["a1", "c1"];
    expect(await sendMorningBalanceReminders(MORNING)).toEqual([]);
    expect(mocks.email).not.toHaveBeenCalled();
    expect(mocks.sms).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    mocks.blocked = [];
    await sendMorningBalanceReminders(MORNING);
    expect(mocks.push).toHaveBeenCalledTimes(1);
  });
});
