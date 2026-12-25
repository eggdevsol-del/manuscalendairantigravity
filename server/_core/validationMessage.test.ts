import { describe, expect, it } from "vitest";
import { z } from "zod";
import { validationMessage } from "./validationMessage";

const said = (schema: z.ZodType, value: unknown) => {
  const result = schema.safeParse(value);
  if (result.success) throw new Error("expected a refusal");
  return validationMessage(result.error);
};

describe("validationMessage", () => {
  it("says which field is too short, too long or missing", () => {
    const form = z.object({
      name: z.string().min(2).max(80),
      phone: z.string().max(30),
    });
    expect(said(form, { name: "a", phone: "1" })).toBe(
      "Name is too short. Use at least 2 characters."
    );
    expect(said(form, { name: "ab", phone: "1".repeat(31) })).toBe(
      "Phone is too long. Use up to 30 characters."
    );
    expect(said(form, { phone: "1" })).toBe("Fill in the name.");
  });

  it("keeps words written in the schema for people", () => {
    const schema = z.object({
      zone: z.string().refine(() => false, "Choose a valid time zone."),
    });
    expect(said(schema, { zone: "x" })).toBe("Choose a valid time zone.");
  });

  it("never names an id or shows a cents limit", () => {
    expect(said(z.object({ bookingId: z.number() }), { bookingId: "x" })).toBe(
      "Something here could not be read. Refresh the page and try again."
    );
    expect(
      said(z.object({ priceCents: z.number().max(500) }), { priceCents: 900 })
    ).toBe("Price is too high.");
  });
});
