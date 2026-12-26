// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ row: null as any, set: vi.fn() }));
vi.mock("../services/stripe", () => ({ stripe: {} }));
vi.mock("../services/sessionPlanFulfillment", () => ({
  fulfillSessionPlan: vi.fn(),
}));
vi.mock("../services/core", () => ({
  getDb: async () => ({
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [m.row] }) }),
    }),
    update: () => ({
      set: (v: unknown) => (
        m.set(v),
        { where: async () => [{ affectedRows: 1 }] }
      ),
    }),
  }),
}));
import { reconciliationRouter } from "./reconciliation";
const retry = () =>
  reconciliationRouter
    .createCaller({ user: { id: "a", role: "admin" } } as any)
    .retryNotification({ id: 4 });
beforeEach(() => m.set.mockClear());

it.each([
  [{ eventType: "email", ageSeconds: 86401 }, /more than a day old/],
  [{ eventType: "lead_claim_link", ageSeconds: null }, /more than a day old/],
  [
    {
      eventType: "email",
      ageSeconds: 60,
      lastError: "Not sent: email is off",
    },
    /closed without being sent/,
  ],
])("never revives %o", async (row, words) => {
  m.row = { lastError: null, ...row };
  await expect(retry()).rejects.toThrow(words);
  expect(m.set).not.toHaveBeenCalled();
});
it.each([
  { eventType: "email", ageSeconds: 600, lastError: "Email service: x" },
  { eventType: "payout_reconcile", ageSeconds: 9999999, lastError: "x" },
])("still retries %o", async row => {
  m.row = row;
  await expect(retry()).resolves.toEqual({ queued: true });
});
