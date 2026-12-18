// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateObjectKey, isOurMediaUrl } from "./r2";

const saved = process.env.R2_PUBLIC_URL;
beforeEach(() => {
  process.env.R2_PUBLIC_URL = "https://pub-x.r2.dev";
});
afterEach(() => {
  process.env.R2_PUBLIC_URL = saved;
});

describe("isOurMediaUrl", () => {
  it("accepts a photo on our media host", () => {
    expect(isOurMediaUrl("https://pub-x.r2.dev/requests/abc.jpg")).toBe(true);
    expect(isOurMediaUrl("https://pub-x.r2.dev/uploads/a/b.png?v=1")).toBe(
      true
    );
  });

  it("refuses http", () => {
    expect(isOurMediaUrl("http://pub-x.r2.dev/requests/abc.jpg")).toBe(false);
  });

  it("refuses look-alike hosts", () => {
    for (const url of [
      "https://pub-x.r2.dev.evil.com/requests/abc.jpg",
      "https://evil.com/https://pub-x.r2.dev/requests/abc.jpg",
      "https://pub-x.r2.dev@evil.com/requests/abc.jpg",
      "https://user:pass@pub-x.r2.dev/requests/abc.jpg",
      "https://pub-x.r2.dev:8443/requests/abc.jpg",
      "https://xpub-x.r2.dev/requests/abc.jpg",
      "https://pub-x.r2.devv/requests/abc.jpg",
    ])
      expect(isOurMediaUrl(url), url).toBe(false);
  });

  it("refuses '..' in raw or percent-encoded form", () => {
    for (const url of [
      "https://pub-x.r2.dev/requests/../secret.jpg",
      "https://pub-x.r2.dev/requests/%2e%2e/secret.jpg",
      "https://pub-x.r2.dev/requests/%2E./secret.jpg",
      "https://pub-x.r2.dev/requests/.%2E/secret.jpg",
      "https://pub-x.r2.dev/requests\\..\\secret.jpg",
    ])
      expect(isOurMediaUrl(url), url).toBe(false);
  });

  it("refuses other schemes, the bare host, junk and over-long URLs", () => {
    for (const url of [
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "https://pub-x.r2.dev",
      "https://pub-x.r2.dev/",
      "not a url",
      "",
      `https://pub-x.r2.dev/requests/${"a".repeat(2048)}.jpg`,
    ])
      expect(isOurMediaUrl(url), url.slice(0, 60)).toBe(false);
  });

  it("keeps to the path prefix of R2_PUBLIC_URL", () => {
    process.env.R2_PUBLIC_URL = "https://media.example.com/tattoi/";
    expect(
      isOurMediaUrl("https://media.example.com/tattoi/requests/a.jpg")
    ).toBe(true);
    expect(
      isOurMediaUrl("https://media.example.com/other/requests/a.jpg")
    ).toBe(false);
    expect(isOurMediaUrl("https://media.example.com/tattoiX/a.jpg")).toBe(
      false
    );
  });

  it("accepts nothing when the media host is not configured", () => {
    delete process.env.R2_PUBLIC_URL;
    expect(isOurMediaUrl("https://pub-x.r2.dev/requests/abc.jpg")).toBe(false);
  });
});

describe("generateObjectKey", () => {
  it("keeps a plain extension and replaces anything else", () => {
    expect(generateObjectKey("avatars", "me.PNG")).toMatch(
      /^avatars\/[0-9a-f-]{36}\.png$/
    );
    expect(generateObjectKey("avatars", "x.ht<ml>")).toMatch(/\.jpg$/);
    expect(generateObjectKey("avatars", "noextension")).toMatch(/\.jpg$/);
  });
});
