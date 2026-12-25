import { z } from "zod";
import { describe, expect, it } from "vitest";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "./trpc";
describe("client error responses", () => {
  it("does not expose database query parameters or stack traces", async () => {
    const app = router({ broken: protectedProcedure.query(() => {
      throw new Error("Failed query: insert into artistSettings params: private@example.test");
    }) });
    const response = await fetchRequestHandler({
      endpoint: "/trpc", req: new Request("http://localhost/trpc/broken"), router: app,
      createContext: () => ({ user: { id: "qa", role: "artist" } }) as any,
    });
    const text = await response.text();
    expect(response.status).toBe(500);
    expect(text).toContain("Please try again");
    expect(text).not.toContain("artistSettings");
    expect(text).not.toContain("private@example.test");
    expect(text).not.toContain('"stack"');
  });
  it("preserves actionable validation messages", async () => {
    const app = router({ invalid: protectedProcedure.query(() => {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a working day." });
    }) });
    const response = await fetchRequestHandler({
      endpoint: "/trpc", req: new Request("http://localhost/trpc/invalid"), router: app,
      createContext: () => ({ user: { id: "qa", role: "artist" } }) as any,
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Choose a working day.");
  });
});
describe("input that does not fit", () => {
  it.each([
    [{ name: "a", phone: "1" }, "Name is too short. Use at least 2 characters."],
    [{ name: "ab", phone: "1".repeat(31) }, "Phone is too long. Use up to 30 characters."],
  ])("answers with one plain sentence, never the list of issues", async (input, words) => {
    const app = router({
      save: protectedProcedure
        .input(z.object({ name: z.string().min(2).max(80), phone: z.string().max(30) }))
        .mutation(() => true),
    });
    const response = await fetchRequestHandler({
      endpoint: "/trpc", router: app,
      req: new Request("http://localhost/trpc/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: input }) }),
      createContext: () => ({ user: { id: "qa", role: "artist" } }) as any,
    });
    const body = await response.json();
    expect(response.status).toBe(400);
    expect((body.error.json ?? body.error).message).toBe(words);
    expect(JSON.stringify(body)).not.toContain("too_small");
  });
});
