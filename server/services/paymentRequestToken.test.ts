// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createPaymentRequestToken,
  issuePaymentRequestToken,
  paymentRequestTokenMatches,
  verifyPaymentRequestToken,
} from "./paymentRequestToken";

const HOURS_48 = 48 * 60 * 60 * 1000;

describe("issuePaymentRequestToken", () => {
  it("returns the expiry signed into the token, 48 hours after it is sent", () => {
    const now = Date.UTC(2026, 11, 18, 10, 0, 0);
    const { token, expiresAt } = issuePaymentRequestToken(7, now);
    expect(expiresAt.getTime()).toBe(now + HOURS_48);
    const [id, expiry] = token.split(".");
    expect(id).toBe("7");
    expect(Number(expiry)).toBe(expiresAt.getTime());
  });

  it("issues a token the verifier accepts for the same request", () => {
    const { token } = issuePaymentRequestToken(12);
    expect(verifyPaymentRequestToken(token)).toEqual({
      valid: true,
      requestId: 12,
    });
  });

  it("reads as expired once its signed expiry has passed", () => {
    const { token } = issuePaymentRequestToken(12, Date.now() - HOURS_48 - 1);
    expect(verifyPaymentRequestToken(token)).toMatchObject({
      valid: false,
      expired: true,
    });
  });

  it("refuses a token whose expiry was changed", () => {
    const { token } = issuePaymentRequestToken(12);
    const [id, expiry, signature] = token.split(".");
    const forged = `${id}.${Number(expiry) + HOURS_48}.${signature}`;
    expect(verifyPaymentRequestToken(forged).valid).toBe(false);
  });

  it("is what createPaymentRequestToken hands out", () => {
    const token = createPaymentRequestToken(3);
    expect(token.startsWith("3.")).toBe(true);
    expect(verifyPaymentRequestToken(token).valid).toBe(true);
  });
});

describe("paymentRequestTokenMatches", () => {
  it("matches only the stored token", () => {
    const first = issuePaymentRequestToken(4, Date.now() - 1000).token;
    const second = issuePaymentRequestToken(4).token;
    expect(paymentRequestTokenMatches(second, second)).toBe(true);
    // the older link is still correctly signed, but it is no longer the request's link
    expect(verifyPaymentRequestToken(first).valid).toBe(true);
    expect(paymentRequestTokenMatches(first, second)).toBe(false);
  });

  it("refuses a different length or a missing stored token without throwing", () => {
    expect(paymentRequestTokenMatches("abc", "abcd")).toBe(false);
    expect(paymentRequestTokenMatches("abc", null)).toBe(false);
    expect(paymentRequestTokenMatches("", "")).toBe(false);
  });
});
