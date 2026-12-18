import { afterEach, describe, expect, it } from "vitest";
import { payMarkKey, writePayMark } from "../pay/usePay";
import { isBalancePaying, markBalancePaying } from "./payingMark";

const sitting = {
  id: 501,
  balanceDueCents: 60000,
  paymentRequest: { id: 9, token: "pr_kai_balance" },
};

afterEach(() => sessionStorage.clear());

describe("a balance being confirmed", () => {
  it("is not paying with no note at all", () => {
    expect(isBalancePaying(sitting)).toBe(false);
  });

  it("honours a payment sent from My booking while the server's figures are unchanged", () => {
    markBalancePaying({
      appointmentId: 501,
      balanceDueCents: 60000,
      requestId: 9,
    });
    expect(isBalancePaying(sitting)).toBe(true);
  });

  it("honours a payment sent from the balance card in Messages (the Pay sheet's own note)", () => {
    writePayMark(payMarkKey.balance(501), 62040);
    expect(isBalancePaying(sitting)).toBe(true);
    expect(isBalancePaying({ ...sitting, id: 502 })).toBe(false);
  });

  it("honours a payment sent from the /pay/ link for the sitting's request", () => {
    writePayMark(payMarkKey.request("pr_kai_balance"), 62040);
    expect(isBalancePaying(sitting)).toBe(true);
    expect(isBalancePaying({ ...sitting, paymentRequest: null })).toBe(false);
  });

  it("lets every note go once the server's balance has moved on", () => {
    markBalancePaying({
      appointmentId: 501,
      balanceDueCents: 60000,
      requestId: 9,
    });
    writePayMark(payMarkKey.balance(501), 62040);
    expect(isBalancePaying({ ...sitting, balanceDueCents: 80000 })).toBe(false);
    expect(sessionStorage.getItem(payMarkKey.balance(501))).toBeNull();
    expect(isBalancePaying(sitting)).toBe(false);
  });

  it("forgets the Pay sheet's note after ten minutes", () => {
    writePayMark(payMarkKey.balance(501), 62040);
    expect(isBalancePaying(sitting, Date.now() + 11 * 60000)).toBe(false);
  });
});
