// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ challenge: undefined as any, pi: {} as any }));
vi.mock("./core", () => {
  const db: any = {
    select: () => ({
      from: () => ({
        where: () => ({ for: async () => (m.challenge ? [m.challenge] : []) }),
      }),
    }),
    query: {
      offerSmsChallenges: { findFirst: async () => m.challenge },
    },
    insert: () => ({
      values: () => ({ onDuplicateKeyUpdate: async () => {} }),
    }),
    update: () => ({ set: () => ({ where: async () => {} }) }),
  };
  return {
    getDb: async () => db,
    withDatabaseTransaction: (work: any) => work(db),
  };
});
import { deliveryNote, requestSmsCode, verifySmsCode } from "./offerDelivery";
import { sanitizeShopDomain, verifyShopifyConnection } from "./shopifyAdminApi";

beforeEach(() => {
  m.challenge = undefined;
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC_test");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "test-only");
  vi.stubEnv("TWILIO_MESSAGING_SERVICE_SID", "MG_test");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const caught = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as { code: string; message: string };
  }
  throw new Error("expected a refusal");
};

describe("reasons for people are sent with a code the app shows", () => {
  it("a second text code within a minute", async () => {
    m.challenge = {
      createdAt: new Date().toISOString().slice(0, 19).replace("T", " "),
      windowStart: "2026-01-01 00:00:00",
      sendCount: 1,
    };
    expect(await caught(requestSmsCode("u", "+61400000000"))).toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: "Wait a minute before requesting another code.",
    });
  });

  it("a wrong or old code", async () => {
    expect(await caught(verifySmsCode("u", "123456"))).toMatchObject({
      code: "BAD_REQUEST",
      message: "This code is incorrect or expired.",
    });
  });

  it("the text company's own words stay in the log", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ code: 21211, message: "raw words" }), {
          status: 400,
        })
      )
    );
    const error = await caught(requestSmsCode("u", "+61400000000"));
    expect(error.code).toBe("BAD_REQUEST");
    expect(error.message).not.toMatch(/21211|raw words|provider|SMS/);
  });

  it("a Shopify store that cannot be used", async () => {
    let bad: any;
    try {
      sanitizeShopDomain("not a shop");
    } catch (e) {
      bad = e;
    }
    expect(bad.code).toBe("BAD_REQUEST");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("getaddrinfo ENOTFOUND x"))
    );
    const error = await caught(
      verifyShopifyConnection("kai.myshopify.com", "token-for-test")
    );
    expect(error.code).toBe("BAD_REQUEST");
    expect(error.message).toBe(
      "We could not reach that store on Shopify. Check the store domain, then try again."
    );
  });
});

describe("deliveryNote", () => {
  it.each([
    ["failed", "SMS provider rejected delivery (21610)."],
    ["failed", "Provider code 30007"],
    ["unknown", "Sender interrupted. Check provider before retrying."],
    ["skipped", "Client has not consented to this channel."],
  ])("%s: never repeats the stored reason", (status, error) => {
    const note = deliveryNote({ status, error });
    expect(note).toBeTruthy();
    expect(note).not.toMatch(/provider|code|consent|\d/i);
  });
  it("says nothing for one that went out", () => {
    expect(deliveryNote({ status: "delivered", error: null })).toBeNull();
  });
});
