import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ row: undefined as any, log: vi.fn() }));
vi.mock("./policyService", () => ({ getPolicyByType: async () => m.row }));
vi.mock("./systemLogService", () => ({ sysLogger: { info: m.log } }));
import {
  checkPolicyShown,
  policyStillShown,
  recordPolicyShown,
} from "./cancellationPolicy";

beforeEach(() => {
  m.row = undefined;
  m.log.mockReset().mockResolvedValue(undefined);
});

describe("the policy a client was shown", () => {
  it("passes when it is the artist's policy now", async () => {
    expect(await checkPolicyShown("mia", "Deposits are non-refundable.")).toBe(
      "Deposits are non-refundable."
    );
    m.row = { content: "A week's notice.", enabled: 1 };
    expect(await checkPolicyShown("mia", "A week's notice.")).toBe(
      "A week's notice."
    );
  });

  it("is refused once the artist has changed it, before anything is charged", async () => {
    m.row = { content: "New words.", enabled: 1 };
    await expect(
      checkPolicyShown("mia", "Deposits are non-refundable.")
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/just changed.*Nothing was charged/),
    });
  });

  it("lets an older page through, with nothing to keep", async () => {
    const policy = await checkPolicyShown("mia", undefined);
    expect(policy).toBeNull();
    await recordPolicyShown({
      policy,
      route: "balance",
      artistId: "mia",
      refs: { bookingId: 1 },
    });
    expect(m.log).not.toHaveBeenCalled();
  });

  it("never refuses a payment already made by bank or cash", async () => {
    expect(await policyStillShown("mia", "Old words.")).toBeNull();
    expect(await policyStillShown("mia", "Deposits are non-refundable.")).toBe(
      "Deposits are non-refundable."
    );
  });

  it("keeps the exact words with what was being paid", async () => {
    await recordPolicyShown({
      policy: "A week's notice.",
      route: "quote_deposit",
      artistId: "mia",
      clientId: "kai",
      refs: { sessionPlanId: 41 },
    });
    expect(m.log).toHaveBeenCalledWith(
      "payment:cancellation_policy",
      expect.any(String),
      {
        route: "quote_deposit",
        artistId: "mia",
        sessionPlanId: 41,
        policy: "A week's notice.",
        rights: "Your rights under consumer law still apply.",
      },
      "kai"
    );
  });
});
