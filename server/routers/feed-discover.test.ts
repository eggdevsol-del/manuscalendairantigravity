// @vitest-environment node
import { describe, expect, it } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as schema from "../../drizzle/schema";
import { discoverCoverCondition } from "./feed";

const render = (tag?: string) =>
  new MySqlDialect().sqlToQuery(discoverCoverCondition(schema.portfolios, tag));

describe("Discover shows one card per artist", () => {
  it("keeps only each artist's newest available piece", () => {
    const q = render();
    expect(q.sql).toContain(
      "= (SELECT MAX(cover.id) FROM `portfolios` AS cover"
    );
    expect(q.sql).toContain("cover.artistId = `portfolios`.`artistId`");
    expect(q.sql).toContain("cover.availabilityState = 'available'");
    expect(q.sql).not.toContain("JSON_CONTAINS");
    expect(q.params).toEqual([]);
  });

  it("with a tag, keeps each artist's newest piece that has that tag", () => {
    const q = render("Realism");
    expect(q.sql).toContain(
      "JSON_CONTAINS(IF(JSON_VALID(cover.tags), LOWER(cover.tags), '[]'), ?)"
    );
    expect(q.params).toEqual([JSON.stringify("realism")]);
  });
});
