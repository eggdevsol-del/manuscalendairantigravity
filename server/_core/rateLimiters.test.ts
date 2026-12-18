// @vitest-environment node
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { afterEach, describe, expect, it } from "vitest";
import { createTRPCClient, httpBatchLink, TRPCClientError } from "@trpc/client";
import superjson from "superjson";
import {
  AUTH_LIMITED_PROCEDURES,
  createAuthLimiter,
  createPublicLimiter,
  createPublicUploadHourlyLimiter,
  createSubmitLimiter,
  createUploadLimiter,
  PUBLIC_LIMITED_PROCEDURES,
  PUBLIC_UPLOAD_PROCEDURE,
  SUBMIT_LIMITED_PROCEDURES,
  trpcProcedureLimiter,
  trpcProcedureNames,
  trustProxySetting,
} from "./rateLimiters";

let server: Server | undefined;
afterEach(() => server?.close());

async function start() {
  const app = express();
  app.set("trust proxy", trustProxySetting({}));
  app.use("/api/trpc", trpcProcedureLimiter(createAuthLimiter()));
  app.use("/api/trpc", trpcProcedureLimiter(createSubmitLimiter()));
  app.use("/api/trpc", trpcProcedureLimiter(createUploadLimiter()));
  app.use("/api/trpc", trpcProcedureLimiter(createPublicUploadHourlyLimiter()));
  app.use("/api/trpc", trpcProcedureLimiter(createPublicLimiter()));
  app.use("/api/trpc", (_req, res) => res.json({ ok: true }));
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (path: string, forwardedFor = "203.0.113.5") =>
    fetch(base + path, {
      method: "POST",
      headers: { "x-forwarded-for": forwardedFor },
    }).then(r => r.status);
}

async function repeat(times: number, call: () => Promise<number>) {
  const statuses: number[] = [];
  for (let i = 0; i < times; i++) statuses.push(await call());
  return statuses;
}

describe("trpcProcedureNames", () => {
  it("reads single, batched and encoded procedure paths as tRPC does", () => {
    expect(trpcProcedureNames("/auth.login")).toEqual(["auth.login"]);
    expect(trpcProcedureNames("/auth.me,upload.getUploadUrl")).toEqual([
      "auth.me",
      "upload.getUploadUrl",
    ]);
    expect(trpcProcedureNames("/auth%2Elogin%2Cauth.me")).toEqual([
      "auth.login",
      "auth.me",
    ]);
    expect(trpcProcedureNames("/anything/auth.login")).toEqual(["auth.login"]);
  });
});

describe("auth rate limit", () => {
  it.each(AUTH_LIMITED_PROCEDURES)(
    "allows 10 calls to %s, then 429",
    async p => {
      const call = await start();
      const statuses = await repeat(11, () => call(`/api/trpc/${p}`));
      expect(statuses).toEqual([...Array(10).fill(200), 429]);
    }
  );

  it("counts a call hidden in a batch, an encoded path or an extra path segment", async () => {
    const call = await start();
    const variants = [
      "/api/trpc/auth.me,auth.login?batch=1",
      "/api/trpc/auth%2Elogin",
      "/api/trpc/x/auth.login",
    ];
    const statuses = await repeat(11, () =>
      call(variants[Math.floor(Math.random() * variants.length)])
    );
    expect(statuses[9]).toBe(200);
    expect(statuses[10]).toBe(429);
  });

  it("counts every limited call in a batch, so batching cannot multiply the allowance", async () => {
    const call = await start();
    const batch = (n: number) =>
      `/api/trpc/${Array(n).fill("auth.login").join(",")}?batch=1`;
    expect(await call(batch(11))).toBe(429);
    expect(await call(batch(6), "198.51.100.8")).toBe(200);
    expect(await call(batch(5), "198.51.100.8")).toBe(429);
  });

  it("lets different auth calls share a batch, each on its own count", async () => {
    const call = await start();
    const statuses = await repeat(10, () =>
      call("/api/trpc/auth.checkEmailExists,auth.login?batch=1")
    );
    expect(statuses).toEqual(Array(10).fill(200));
    expect(await call("/api/trpc/auth.login")).toBe(429);
  });

  it("does not limit other procedures or other callers", async () => {
    const call = await start();
    await repeat(11, () => call("/api/trpc/auth.login"));
    expect(await call("/api/trpc/auth.me")).toBe(200);
    expect(await call("/api/trpc/auth.loginHistory")).toBe(200);
    expect(await call("/api/trpc/auth.login", "198.51.100.7")).toBe(200);
  });

  it("cannot be escaped by sending a made-up X-Forwarded-For entry", async () => {
    const call = await start();
    let n = 0;
    const statuses = await repeat(11, () =>
      call("/api/trpc/auth.login", `10.0.0.${n++}, 203.0.113.5`)
    );
    expect(statuses[10]).toBe(429);
  });
});

describe("upload rate limit", () => {
  it("applies to tRPC upload procedures, alone or batched", async () => {
    const call = await start();
    let n = 0;
    const statuses = await repeat(21, () =>
      call(
        n++ % 2
          ? "/api/trpc/upload.getUploadUrl"
          : "/api/trpc/auth.me,upload.uploadImage?batch=1"
      )
    );
    expect(statuses[19]).toBe(200);
    expect(statuses[20]).toBe(429);
    expect(await call("/api/trpc/uploads.other")).toBe(200);
  });

  it("counts every upload in a batch", async () => {
    const call = await start();
    const batch = (n: number) =>
      `/api/trpc/${Array(n).fill("upload.getUploadUrl").join(",")}?batch=1`;
    expect(await call(batch(21))).toBe(429);
    expect(await call(batch(20), "198.51.100.9")).toBe(200);
    expect(await call("/api/trpc/upload.uploadImage", "198.51.100.9")).toBe(
      429
    );
  });
});

describe("claim link procedures", () => {
  it("are limited like the other sign-in calls", () => {
    expect(AUTH_LIMITED_PROCEDURES).toContain("auth.claimLeadByEmailLink");
    expect(AUTH_LIMITED_PROCEDURES).toContain("auth.resendClaimLink");
  });
});

describe("submit rate limit", () => {
  const submitLimiter = createSubmitLimiter();

  it("names the public and signed-in request submits, and nothing else", () => {
    expect(SUBMIT_LIMITED_PROCEDURES).toEqual([
      "funnel.submitPublicBooking",
      "consultations.create",
      "sessionPlans.createFromService",
    ]);
    for (const p of SUBMIT_LIMITED_PROCEDURES)
      expect(submitLimiter.matches(p)).toBe(true);
    for (const p of [
      "funnel.uploadPublicImage",
      "funnel.getPublicArtist",
      "consultations.list",
      "consultations.createDraft",
      "sessionPlans.create",
      "appointments.create",
      "auth.login",
    ])
      expect(submitLimiter.matches(p)).toBe(false);
  });

  it.each(SUBMIT_LIMITED_PROCEDURES)(
    "allows 10 calls to %s in 15 minutes, then 429",
    async p => {
      const call = await start();
      const statuses = await repeat(11, () => call(`/api/trpc/${p}`));
      expect(statuses).toEqual([...Array(10).fill(200), 429]);
    }
  );

  it("counts each procedure separately and each caller separately", async () => {
    const call = await start();
    await repeat(10, () => call("/api/trpc/funnel.submitPublicBooking"));
    expect(await call("/api/trpc/funnel.submitPublicBooking")).toBe(429);
    expect(await call("/api/trpc/consultations.create")).toBe(200);
    expect(
      await call("/api/trpc/funnel.submitPublicBooking", "198.51.100.30")
    ).toBe(200);
    expect(await call("/api/trpc/funnel.getPublicArtist")).toBe(200);
  });

  it("counts every submit in a batch", async () => {
    const call = await start();
    const batch = (k: number) =>
      `/api/trpc/${Array(k).fill("consultations.create").join(",")}?batch=1`;
    expect(await call(batch(11))).toBe(429);
    expect(await call(batch(6), "198.51.100.31")).toBe(200);
    expect(await call(batch(5), "198.51.100.31")).toBe(429);
  });

  it("answers the 11th call with a 429 the tRPC client can read, batched", async () => {
    const call = await start();
    await repeat(10, () => call("/api/trpc/funnel.submitPublicBooking"));
    const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/trpc/funnel.getPublicArtist,funnel.submitPublicBooking?batch=1`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.5" },
    });
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body).toHaveLength(2);
    expect(body[1].error.json).toEqual({
      message: "Too many requests sent. Please try again in a few minutes.",
      code: -32029,
      data: {
        code: "TOO_MANY_REQUESTS",
        httpStatus: 429,
        path: "funnel.submitPublicBooking",
      },
    });
  });
});

describe("public photo upload rate limit", () => {
  it("is matched by the per-minute upload limiter and the hourly limiter", () => {
    expect(PUBLIC_UPLOAD_PROCEDURE).toBe("funnel.uploadPublicImage");
    expect(createUploadLimiter().matches("funnel.uploadPublicImage")).toBe(
      true
    );
    expect(
      createPublicUploadHourlyLimiter().matches("funnel.uploadPublicImage")
    ).toBe(true);
    expect(createUploadLimiter().matches("funnel.submitPublicBooking")).toBe(
      false
    );
    expect(
      createPublicUploadHourlyLimiter().matches("upload.uploadImage")
    ).toBe(false);
  });

  it("allows 20 uploads a minute per caller, then 429 in the tRPC shape", async () => {
    const call = await start();
    const statuses = await repeat(21, () =>
      call("/api/trpc/funnel.uploadPublicImage")
    );
    expect(statuses).toEqual([...Array(20).fill(200), 429]);
    expect(
      await call("/api/trpc/funnel.uploadPublicImage", "198.51.100.40")
    ).toBe(200);
    const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/trpc/funnel.uploadPublicImage?batch=1`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.5" },
    });
    expect(res.status).toBe(429);
    expect((await res.json())[0].error.json).toMatchObject({
      message: "Too many uploads, please try again in a minute.",
      data: { code: "TOO_MANY_REQUESTS", path: "funnel.uploadPublicImage" },
    });
  });

  it("shares the per-minute allowance with signed-in uploads", async () => {
    const call = await start();
    await repeat(20, () => call("/api/trpc/upload.uploadImage"));
    expect(await call("/api/trpc/funnel.uploadPublicImage")).toBe(429);
  });

  it("allows 120 public uploads an hour per caller, then 429", async () => {
    const app = express();
    app.set("trust proxy", trustProxySetting({}));
    app.use(
      "/api/trpc",
      trpcProcedureLimiter(createPublicUploadHourlyLimiter())
    );
    app.use("/api/trpc", (_req, res) => res.json({ ok: true }));
    server = app.listen(0);
    await new Promise(resolve => server!.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trpc/`;
    const post = (path: string, ip = "203.0.113.5") =>
      fetch(base + path, {
        method: "POST",
        headers: { "x-forwarded-for": ip },
      });
    const batch = `${Array(60).fill("funnel.uploadPublicImage").join(",")}?batch=1`;
    expect((await post(batch)).status).toBe(200);
    expect((await post(batch)).status).toBe(200);
    const over = await post("funnel.uploadPublicImage");
    expect(over.status).toBe(429);
    expect((await over.json()).error.json.message).toBe(
      "Too many uploads, please try again later."
    );
    expect(
      (await post("funnel.uploadPublicImage", "198.51.100.41")).status
    ).toBe(200);
    expect((await post("upload.uploadImage")).status).toBe(200);
  });
});

describe("public openings rate limit", () => {
  it("names booking.publicOpenings", () => {
    expect(PUBLIC_LIMITED_PROCEDURES).toContain("booking.publicOpenings");
  });

  it("allows 30 calls a minute per caller, then 429, alone or batched", async () => {
    const call = await start();
    let n = 0;
    const statuses = await repeat(31, () =>
      call(
        n++ % 2
          ? "/api/trpc/booking.publicOpenings"
          : "/api/trpc/feed.getPublicArtistProfile,booking.publicOpenings?batch=1"
      )
    );
    expect(statuses.slice(0, 30)).toEqual(Array(30).fill(200));
    expect(statuses[30]).toBe(429);
    // another caller, and other procedures, are not held back
    expect(await call("/api/trpc/booking.publicOpenings", "198.51.100.20")).toBe(
      200
    );
    expect(await call("/api/trpc/feed.getPublicArtistProfile")).toBe(200);
  });

  it("counts every call in a batch", async () => {
    const call = await start();
    const batch = (k: number) =>
      `/api/trpc/${Array(k).fill("booking.publicOpenings").join(",")}?batch=1`;
    expect(await call(batch(31))).toBe(429);
    expect(await call(batch(30), "198.51.100.21")).toBe(200);
    expect(await call("/api/trpc/booking.publicOpenings", "198.51.100.21")).toBe(
      429
    );
  });

  it("answers in words the tRPC client can read", async () => {
    const call = await start();
    await repeat(30, () => call("/api/trpc/booking.publicOpenings"));
    const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/trpc/booking.publicOpenings`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.5" },
    });
    expect(res.status).toBe(429);
    expect((await res.json()).error.json).toMatchObject({
      message: "Too many requests, please try again in a minute.",
      data: { code: "TOO_MANY_REQUESTS", path: "booking.publicOpenings" },
    });
  });
});

describe("429 response", () => {
  it("is a tRPC error the real client can read, single or batched", async () => {
    const call = await start();
    await repeat(10, () => call("/api/trpc/auth.login"));
    const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/trpc`;
    const headers = { "x-forwarded-for": "203.0.113.5" };
    const message = "Too many attempts, please try again in a few minutes.";

    const single = await fetch(`${url}/auth.login`, {
      method: "POST",
      headers,
    });
    expect(single.status).toBe(429);
    expect(await single.json()).toEqual({
      error: {
        json: {
          message,
          code: -32029,
          data: {
            code: "TOO_MANY_REQUESTS",
            httpStatus: 429,
            path: "auth.login",
          },
        },
      },
    });

    const client = createTRPCClient<any>({
      links: [httpBatchLink({ url, transformer: superjson, headers })],
    }) as any;
    // Two mutations sent in one tick travel as one batch of two.
    const results = await Promise.allSettled([
      client.auth.logout.mutate(),
      client.auth.login.mutate({ email: "a@example.com", password: "x" }),
    ]);
    for (const result of results) {
      expect(result.status).toBe("rejected");
      const error = (result as PromiseRejectedResult).reason;
      expect(error).toBeInstanceOf(TRPCClientError);
      expect(error.message).toBe(message);
      expect(error.data.code).toBe("TOO_MANY_REQUESTS");
    }
  });
});

describe("trustProxySetting", () => {
  it("trusts one hop by default and honours TRUST_PROXY_HOPS", () => {
    expect(trustProxySetting({})).toBe(1);
    expect(trustProxySetting({ TRUST_PROXY_HOPS: "2" })).toBe(2);
    expect(trustProxySetting({ TRUST_PROXY_HOPS: "0" })).toBe(0);
    expect(trustProxySetting({ TRUST_PROXY_HOPS: "true" })).toBe(1);
  });

  it("treats an empty or blank TRUST_PROXY_HOPS as unset", () => {
    expect(trustProxySetting({ TRUST_PROXY_HOPS: "" })).toBe(1);
    expect(trustProxySetting({ TRUST_PROXY_HOPS: "  " })).toBe(1);
  });
});
