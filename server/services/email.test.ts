// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPORT_EMAIL } from "../../shared/support";
import { EmailSendError, sendEmail } from "./email";
import { emailContent } from "./emailLayout";

const answer = vi.fn();
const reply = (status: number, name?: string) =>
  new Response(JSON.stringify({ name, message: "sam@example.com is bad" }), {
    status,
  });
const sent = () => JSON.parse(answer.mock.calls[0][1].body);
const mail = { to: "sam@example.com", subject: "Hello", body: "Words" };
beforeEach(() => {
  answer.mockReset().mockResolvedValue(reply(200));
  vi.stubGlobal("fetch", answer);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("RESEND_API_KEY", "test");
  vi.stubEnv("EMAIL_FROM", "Tattoi <hi@x.test>");
  vi.stubEnv("APP_URL", "https://app.example.test");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sendEmail", () => {
  it("sends plain and web versions, with replies going to support", async () => {
    await sendEmail(mail);
    expect(sent()).toMatchObject({ reply_to: SUPPORT_EMAIL, text: "Words" });
    expect(sent().html).toContain("Words");
  });
  it("uses the reply address it is given, and keeps the subject to one line", async () => {
    await sendEmail({
      ...mail,
      subject: "A\r\nBcc: x",
      replyTo: "artist@example.com",
    });
    expect(sent()).toMatchObject({
      reply_to: "artist@example.com",
      subject: "A Bcc: x",
    });
  });
  it.each([
    [422, "validation_error", "permanent"],
    [400, "validation_error", "permanent"],
    [401, "missing_api_key", "account"],
    [403, "invalid_api_key", "account"],
    [403, "validation_error", "account"],
    [422, "invalid_from_address", "account"],
    [429, "daily_quota_exceeded", "quota"],
    [429, "rate_limit_exceeded", "temporary"],
    [409, "concurrent_idempotent_requests", "temporary"],
    [500, "internal_server_error", "temporary"],
  ])(
    "%i %s is %s, and the error repeats no address",
    async (status, name, kind) => {
      answer.mockResolvedValue(reply(status, name));
      const error: EmailSendError = await sendEmail(mail, "k").catch(e => e);
      expect(error).toBeInstanceOf(EmailSendError);
      expect(error.kind).toBe(kind);
      expect(error.detail).toBe(`Email service: ${kind}, ${status} ${name}`);
      expect(error.message + error.detail).not.toContain("@");
    }
  );
  it("logs a refused account once until an email goes out again", async () => {
    await sendEmail(mail);
    answer.mockImplementation(async () => reply(403, "invalid_api_key"));
    await sendEmail(mail).catch(() => {});
    await sendEmail(mail).catch(() => {});
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.error).mock.calls[0][0]).toContain(
      "403 invalid_api_key"
    );
    answer.mockImplementation(async () => reply(200));
    await sendEmail(mail);
    answer.mockImplementation(async () => reply(403, "invalid_api_key"));
    await sendEmail(mail).catch(() => {});
    expect(console.error).toHaveBeenCalledTimes(2);
  });
  it("never repeats an error name that is not one", async () => {
    answer.mockResolvedValue(reply(422, "sam@example.com refused"));
    const error: EmailSendError = await sendEmail(mail).catch(e => e);
    expect(error.detail).toBe("Email service: permanent, 422 unknown");
  });
  it("counts no answer as temporary", async () => {
    answer.mockRejectedValue(new Error("timeout"));
    await expect(sendEmail(mail)).rejects.toMatchObject({
      kind: "temporary",
      status: 0,
    });
  });
  it("treats a key already used with other words as already sent", async () => {
    answer.mockResolvedValue(reply(409, "invalid_idempotent_request"));
    await expect(sendEmail(mail, "outbox-1")).resolves.toBeUndefined();
  });
});

describe("emailContent", () => {
  it("escapes everything a person typed", () => {
    const { html } = emailContent({
      body: `Hi <img src=x onerror=1> & "you"`,
      button: { label: "<b>Go</b>", url: `https://x.test/?a="><script>` },
    });
    expect(html).not.toMatch(/<img|<script|<b>/);
    expect(html).toContain("&lt;img");
  });
  it("puts the button's link in the plain version too", () => {
    const { text, html } = emailContent({
      body: "Words",
      button: { label: "See it", url: "https://app.example.test/bookings" },
    });
    expect(text).toBe("Words\n\nSee it:\nhttps://app.example.test/bookings");
    expect(html.match(/<a /g)).toHaveLength(1);
  });
  it("makes a button only of a link to this site, and never a second one", () => {
    const own = "https://app.example.test/claim?t=1";
    const body = `Open it:\n${own}\n\nhttps://evil.test/x\n\n${own}`;
    const { text, html } = emailContent({ body });
    expect(text).toBe(body);
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain(`href="${own}"`);
    expect(html).not.toContain(`href="https://evil.test`);
  });
  it("never links to anything but a web page", () => {
    const { html } = emailContent({
      body: "Words",
      button: { label: "Go", url: "javascript:alert(1)" },
    });
    expect(html).not.toContain("<a ");
  });
});
