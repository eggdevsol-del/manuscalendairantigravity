// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  balance: vi.fn(),
  lapse: vi.fn(),
  nudge: vi.fn(),
  links: vi.fn(),
  offers: vi.fn(),
}));
vi.mock("./balanceReminder", () => ({
  sendMorningBalanceReminders: m.balance,
}));
vi.mock("./quoteLapse", () => ({ lapseQuotes: m.lapse, nudgeQuotes: m.nudge }));
vi.mock("./paymentRequestClose", () => ({
  expireLapsedPaymentRequests: m.links,
}));
vi.mock("./offerExpiry", () => ({
  expireOffersStep: {
    name: "close lapsed waitlist offers",
    everyMinutes: 5,
    run: (now: Date) => m.offers(now),
  },
}));

import {
  balanceReminderStep,
  resetScheduler,
  runTick,
  STEPS,
  TICK_MS,
  type SchedulerStep,
} from "./scheduler";

const at = (iso: string) => new Date(iso);
const MIN = 60000;

beforeEach(() => {
  resetScheduler();
  vi.clearAllMocks();
  m.balance.mockResolvedValue([]);
  m.lapse.mockResolvedValue({});
  m.nudge.mockResolvedValue({});
  m.links.mockResolvedValue({});
  m.offers.mockResolvedValue({});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("the tick", () => {
  it("runs every five minutes and registers the balance reminder, quote lapse and nudge, and payment links", () => {
    expect(TICK_MS).toBe(5 * MIN);
    expect(STEPS.map(s => [s.name, s.everyMinutes])).toEqual([
      ["balance reminders", 5],
      ["lapse quotes", 5],
      ["nudge quotes", 5],
      ["close lapsed payment links", 60],
      ["close lapsed waitlist offers", 5],
    ]);
  });

  it("a step that throws does not stop the others", async () => {
    const order: string[] = [];
    const steps: SchedulerStep[] = [
      {
        name: "a",
        everyMinutes: 5,
        run: async () => {
          order.push("a");
          throw new Error("broken");
        },
      },
      { name: "b", everyMinutes: 5, run: async () => void order.push("b") },
    ];
    expect(await runTick(at("2027-01-01T00:00:00Z"), steps)).toEqual({
      a: "failed",
      b: "ran",
    });
    expect(order).toEqual(["a", "b"]);
  });

  it("runs each step at most as often as it asks", async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const hourly: SchedulerStep[] = [{ name: "hourly", everyMinutes: 60, run }];
    const start = +at("2027-01-01T00:00:00Z");
    for (let t = 0; t <= 125; t += 5)
      await runTick(new Date(start + t * MIN), hourly);
    expect(run.mock.calls.map(c => (+c[0] - start) / MIN)).toEqual([
      0, 60, 120,
    ]);
  });

  it("does not overlap a tick that is still running", async () => {
    let finish!: () => void;
    const slow: SchedulerStep[] = [
      {
        name: "slow",
        everyMinutes: 5,
        run: () => new Promise<void>(resolve => (finish = resolve)),
      },
    ];
    const first = runTick(at("2027-01-01T00:00:00Z"), slow);
    expect(await runTick(at("2027-01-01T00:05:00Z"), slow)).toBeNull();
    finish();
    expect(await first).toEqual({ slow: "ran" });
  });

  it("runs the real steps with the tick's time", async () => {
    const now = at("2027-01-01T03:00:00Z");
    await runTick(now);
    expect(m.lapse).toHaveBeenCalledWith(now);
    expect(m.nudge).toHaveBeenCalledWith(now);
    expect(m.links).toHaveBeenCalledWith(now);
    // 3 am UTC is before the balance hour
    expect(m.balance).not.toHaveBeenCalled();
  });
});

describe("the balance reminder step", () => {
  it("runs once a day at or after the hour, as before", async () => {
    await balanceReminderStep.run(at("2027-01-01T20:55:00Z"));
    expect(m.balance).not.toHaveBeenCalled();
    await balanceReminderStep.run(at("2027-01-01T21:00:00Z"));
    await balanceReminderStep.run(at("2027-01-01T21:05:00Z"));
    await balanceReminderStep.run(at("2027-01-01T23:55:00Z"));
    expect(m.balance).toHaveBeenCalledTimes(1);
    await balanceReminderStep.run(at("2027-01-02T21:00:00Z"));
    expect(m.balance).toHaveBeenCalledTimes(2);
  });

  it("after a failure tries again an hour later, not every tick", async () => {
    m.balance.mockRejectedValueOnce(new Error("mail down"));
    await expect(
      balanceReminderStep.run(at("2027-01-01T21:00:00Z"))
    ).rejects.toThrow("mail down");
    await balanceReminderStep.run(at("2027-01-01T21:05:00Z"));
    await balanceReminderStep.run(at("2027-01-01T21:55:00Z"));
    expect(m.balance).toHaveBeenCalledTimes(1);
    await balanceReminderStep.run(at("2027-01-01T22:00:00Z"));
    expect(m.balance).toHaveBeenCalledTimes(2);
    await balanceReminderStep.run(at("2027-01-01T22:05:00Z"));
    expect(m.balance).toHaveBeenCalledTimes(2);
  });

  it("is one failing step among others in a tick", async () => {
    m.balance.mockRejectedValueOnce(new Error("mail down"));
    expect(await runTick(at("2027-01-01T21:00:00Z"))).toEqual({
      "balance reminders": "failed",
      "lapse quotes": "ran",
      "nudge quotes": "ran",
      "close lapsed payment links": "ran",
      "close lapsed waitlist offers": "ran",
    });
  });
});
