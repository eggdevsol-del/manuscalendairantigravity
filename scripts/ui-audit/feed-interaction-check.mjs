import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { response } from "./ivory-fixtures.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.AUDIT_BROWSER,
});
const out = process.env.AUDIT_OUT || "/private/tmp/tattoi-feed-audit";
await mkdir(out, { recursive: true });
const context = await browser.newContext({
  viewport: { width: 402, height: 874 },
  hasTouch: true,
  isMobile: true,
  serviceWorkers: "block",
});
await context.addInitScript(() => {
  localStorage.setItem("authToken", "test");
  localStorage.setItem("tattoi-theme-override", "light");
  sessionStorage.setItem("splashShown", "true");
});
let likes = 0,
  requests = 0;
await context.route("**/*", async route => {
  const u = new URL(route.request().url());
  if (u.hostname !== "127.0.0.1") return route.abort();
  if (u.pathname === "/__ivory_artwork.png")
    return route.fulfill({
      path: resolve("output/tattoi-ivory-complete/assets/botanical.png"),
      contentType: "image/png",
    });
  if (u.pathname.startsWith("/api/trpc/"))
    return route.fulfill({
      json: u.pathname
        .split("/")
        .at(-1)
        .split(",")
        .map(name => {
          if (name === "portfolio.toggleLike") {
            likes++;
            return { result: { data: { json: { liked: true } } } };
          }
          if (name === "consultations.create") {
            requests++;
            if (requests === 1)
              return {
                error: {
                  json: {
                    message: "Network unavailable",
                    code: -32603,
                    data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
                  },
                },
              };
            return {
              result: { data: { json: { id: 45, conversationId: 12 } } },
            };
          }
          let data = response(name, "client");
          if (
            name === "feed.getPublicArtistProfile" ||
            name === "feed.getArtistPublicProfile"
          )
            data = { ...data, bookingEnabled: true, services: [] };
          if (name === "offers.list")
            data = {
              enabled: true,
              role: "client",
              campaigns: [],
              offers: [],
              incoming: [],
            };
          if (name === "feed.getDiscoverFeed")
            data = {
              ...data,
              cards: Array.from({ length: 4 }, (_, i) => ({
                ...data.cards[0],
                id: 701 + i,
                // Discover shows one card per artist
                artistId: `artist-${i + 1}`,
                artistSlug: `artist-${i + 1}`,
              })),
            };
          return { result: { data: { json: data } } };
        }),
    });
  if (u.pathname === "/api/version")
    return route.fulfill({ json: { version: "3.2.3" } });
  return route.continue();
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.setDefaultTimeout(10000);
const assert = (value, message) => {
  if (!value) throw new Error(message);
  console.log("PASS " + message);
};
try {
  await page.goto(
    (process.env.AUDIT_URL || "http://127.0.0.1:5196") + "/discover",
    { waitUntil: "networkidle" }
  );
  await page.addStyleTag({
    content:
      ":root{--app-safe-top:54px!important;--app-safe-bottom:34px!important}",
  });
  await page
    .getByRole("button", { name: "View artist", exact: true })
    .nth(1)
    .scrollIntoViewIfNeeded();
  const scrollBefore = await page
    .locator(".client-home-content")
    .first()
    .evaluate(el => el.scrollTop);
  await page
    .getByRole("button", { name: "View artist", exact: true })
    .nth(1)
    .click();
  const profile = page.getByRole("region", { name: /’s page$/ });
  await profile.waitFor();
  const ask = profile.getByRole("button", {
    name: "Request a tattoo",
    exact: true,
  });
  await ask.click();
  const request = page.getByRole("dialog", {
    name: "Request a tattoo",
    exact: true,
  });
  await request.waitFor();
  await page.waitForTimeout(400);
  await page.keyboard.press("Tab");
  assert(
    await request.evaluate(el => el.contains(document.activeElement)),
    "request keyboard focus remains inside the sheet"
  );
  await page.keyboard.press("Escape");
  await request.waitFor({ state: "detached" });
  assert((await profile.count()) === 1, "Escape dismisses only the request");
  assert(
    await ask.evaluate(el => el === document.activeElement),
    "closing the request restores focus to its button"
  );
  await ask.click();
  await request.waitFor();
  const idea = request.getByLabel(/^Your idea/);
  await idea.fill("An olive branch tattoo on my forearm");
  const send = request.getByRole("button", { name: /^Send to / });
  assert(
    (await send.getAttribute("aria-disabled")) === "true",
    "an account with no date of birth is asked for one first"
  );
  await request.getByLabel("Day of birth", { exact: true }).fill("04");
  await request.getByLabel("Month of birth", { exact: true }).fill("07");
  await request.getByLabel("Year of birth", { exact: true }).fill("1995");
  await send.click();
  await request.getByRole("alert").waitFor();
  assert(
    (await idea.inputValue()) === "An olive branch tattoo on my forearm",
    "failed request preserves draft"
  );
  await send.click();
  const sent = page.getByRole("dialog", { name: "Request sent", exact: true });
  await sent.waitFor();
  const messages = await sent
    .getByRole("link", { name: "Open your messages", exact: true })
    .boundingBox();
  assert(
    messages && messages.y >= 54 && messages.y + messages.height <= 840,
    "success action fits above the iPhone home indicator"
  );
  await page.screenshot({ path: out + "/request-sent.png" });
  await sent.getByRole("button", { name: "Close", exact: true }).click();
  await sent.waitFor({ state: "detached" });
  assert(requests === 2, "retry sends one request per attempt");
  await profile
    .getByRole("button", { name: /^Open photo: / })
    .first()
    .click();
  const work = page.getByRole("dialog", { name: /’s work$/ });
  await work.waitFor();
  await page.keyboard.press("Escape");
  await work.waitFor({ state: "detached" });
  assert(
    (await profile.count()) === 1,
    "Escape leaves artwork view inside the artist's page"
  );
  await profile.getByRole("button", { name: "Discover", exact: true }).click();
  await profile.waitFor({ state: "detached" });
  await page
    .locator(".client-home-content:not([inert])")
    .getByRole("button", { name: "Like artwork", exact: true })
    .first()
    .click();
  await page
    .locator(".client-home-content:not([inert])")
    .getByRole("button", { name: "Unlike artwork", exact: true })
    .first()
    .waitFor();
  await page.waitForTimeout(800);
  assert(likes === 1, "artwork like calls persistent mutation");
  await page
    .locator(".artist-focus-pill .artist-focus-pill-back")
    .first()
    .click();
  await page.waitForTimeout(500);
  const after = await page
    .locator(".client-home-content")
    .first()
    .evaluate(el => el.scrollTop);
  assert(
    Math.abs(after - scrollBefore) < 3,
    "Discover scroll position restored after the artist's page and focus exit"
  );
  await page
    .locator(".client-home-content")
    .first()
    .evaluate(el => {
      el.scrollTop = 0;
    });
  await page.waitForTimeout(200);
  assert(
    await page
      .locator(".client-home-header")
      .evaluate(el => !el.classList.contains("header-hidden")),
    "header continues responding after focus unmount"
  );
  assert(errors.length === 0, "no browser exceptions");
  await page.screenshot({ path: out + "/discover.png" });
} finally {
  await browser.close();
}
