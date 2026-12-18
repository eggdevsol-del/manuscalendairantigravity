// @vitest-environment node
import { describe, expect, it } from "vitest";
import { studioCalendarFor } from "./studioCalendarView";

const rows = [
  { id: 5, artistId: "me", pendingRequest: { id: 1 }, pendingMove: { id: 3 } },
  {
    id: 6,
    artistId: "other",
    pendingRequest: { id: 2 },
    pendingMove: { id: 4 },
  },
  { id: 7, artistId: "other", pendingRequest: null, pendingMove: { id: 8 } },
];

describe("a studio calendar as one member sees it", () => {
  it("hides another artist's payment link and waiting move from a plain member", () => {
    const seen = studioCalendarFor(rows, "me", "artist");
    expect(seen[0]).toEqual(rows[0]);
    expect(seen[1]).toMatchObject({ pendingRequest: null, pendingMove: null });
    expect(seen[2]).toMatchObject({ pendingRequest: null, pendingMove: null });
  });

  it.each(["owner", "manager"])("shows a studio %s everything", role => {
    expect(studioCalendarFor(rows, "me", role)).toEqual(rows);
  });

  it("adds no pendingMove to rows read without one", () => {
    const [row] = studioCalendarFor(
      [{ id: 9, artistId: "other", pendingRequest: { id: 1 } }],
      "me",
      "artist"
    );
    expect(row).toEqual({ id: 9, artistId: "other", pendingRequest: null });
  });
});
