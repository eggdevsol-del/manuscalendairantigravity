// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { checkRequestPhotos, REQUEST_PHOTOS_MESSAGE } from "./requestPhotos";

const saved = process.env.R2_PUBLIC_URL;
const ours = (name: string) => `https://pub-x.r2.dev/requests/${name}.jpg`;

/** Reads the column = value and column IN (...) pairs out of a drizzle condition. */
function conditions(
  node: any,
  out: { column: string; values: unknown[] }[] = []
) {
  const chunks: any[] = node?.queryChunks ?? [];
  chunks.forEach((chunk, index) => {
    if (chunk?.queryChunks) conditions(chunk, out);
    else if (chunk?.name && chunk?.table) {
      const next = chunks[index + 2];
      const values = Array.isArray(next)
        ? next.map((item: any) => item?.value ?? item)
        : [next?.value ?? next];
      out.push({ column: chunk.name, values });
    }
  });
  return out;
}

const portfolios = [
  {
    artistId: "artist-1",
    imageUrl: "https://ink.example.com/own.jpg",
    cdnUrl: null,
  },
  {
    artistId: "artist-1",
    imageUrl: "https://pub-x.r2.dev/portfolio/a.jpg",
    cdnUrl: "https://scontent.cdninstagram.com/own-ig.jpg",
  },
  {
    artistId: "artist-2",
    imageUrl: "https://ink.example.com/theirs.jpg",
    cdnUrl: null,
  },
];
let queries: { column: string; values: unknown[] }[][] = [];
const db = {
  select: () => ({
    from: () => ({
      where: async (where: any) => {
        const found = conditions(where);
        queries.push(found);
        const artist = found.find(item => item.column === "artistId")!
          .values[0];
        const wanted = new Set(
          found
            .filter(item => item.column !== "artistId")
            .flatMap(item => item.values)
        );
        return portfolios
          .filter(row => row.artistId === artist)
          .filter(row => wanted.has(row.imageUrl) || wanted.has(row.cdnUrl))
          .map(({ imageUrl, cdnUrl }) => ({ imageUrl, cdnUrl }));
      },
    }),
  }),
} as any;

async function refusal(run: Promise<unknown>) {
  const error = await run.then(
    () => null,
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(TRPCError);
  expect((error as TRPCError).code).toBe("BAD_REQUEST");
  expect((error as TRPCError).message).toBe(REQUEST_PHOTOS_MESSAGE);
}

beforeEach(() => {
  process.env.R2_PUBLIC_URL = "https://pub-x.r2.dev";
  queries = [];
});
afterEach(() => {
  process.env.R2_PUBLIC_URL = saved;
});

describe("checkRequestPhotos", () => {
  it("accepts photos on our media host without a query", async () => {
    const result = await checkRequestPhotos(
      db,
      "artist-1",
      [ours("a")],
      [ours("b")]
    );
    expect(result).toEqual({
      referenceUrls: [ours("a")],
      placementUrls: [ours("b")],
    });
    expect(queries).toEqual([]);
  });

  it("accepts 10 photos across both lists and refuses 11", async () => {
    const ten = Array.from({ length: 10 }, (_, i) => ours(`p${i}`));
    await expect(
      checkRequestPhotos(db, "artist-1", ten.slice(0, 6), ten.slice(6))
    ).resolves.toEqual({
      referenceUrls: ten.slice(0, 6),
      placementUrls: ten.slice(6),
    });
    await refusal(
      checkRequestPhotos(db, "artist-1", ten.slice(0, 6), [
        ...ten.slice(6),
        ours("p10"),
      ])
    );
    await refusal(
      checkRequestPhotos(db, "artist-1", [...ten, ours("p10")], [])
    );
  });

  it("collapses duplicates before counting", async () => {
    const ten = Array.from({ length: 10 }, (_, i) => ours(`p${i}`));
    const result = await checkRequestPhotos(
      db,
      "artist-1",
      [...ten, ten[0], ten[1]],
      [ten[2], ours("p0")]
    );
    expect(result).toEqual({ referenceUrls: ten, placementUrls: [] });
  });

  it("refuses a foreign host", async () => {
    await refusal(
      checkRequestPhotos(db, "artist-1", ["https://evil.example.com/a.jpg"], [])
    );
    await refusal(
      checkRequestPhotos(
        db,
        "artist-1",
        [],
        ["https://pub-x.r2.dev.evil.com/a.jpg"]
      )
    );
  });

  it("accepts the artist's own work by imageUrl or cdnUrl in one query", async () => {
    const own = [
      "https://ink.example.com/own.jpg",
      "https://scontent.cdninstagram.com/own-ig.jpg",
    ];
    const result = await checkRequestPhotos(
      db,
      "artist-1",
      [own[0], ours("a")],
      [own[1]]
    );
    expect(result).toEqual({
      referenceUrls: [own[0], ours("a")],
      placementUrls: [own[1]],
    });
    expect(queries).toHaveLength(1);
    const [query] = queries;
    expect(query.find(item => item.column === "artistId")?.values).toEqual([
      "artist-1",
    ]);
    // only the URLs that are not ours are looked up
    for (const item of query.filter(item => item.column !== "artistId"))
      expect(item.values).toEqual(own);
  });

  it("refuses another artist's work", async () => {
    await refusal(
      checkRequestPhotos(
        db,
        "artist-1",
        ["https://ink.example.com/theirs.jpg"],
        []
      )
    );
    await expect(
      checkRequestPhotos(
        db,
        "artist-2",
        ["https://ink.example.com/theirs.jpg"],
        []
      )
    ).resolves.toBeTruthy();
  });

  it("refuses non-string, empty and over-long entries", async () => {
    for (const bad of [5, null, "", `${ours("x")}${"a".repeat(2048)}`])
      await refusal(checkRequestPhotos(db, "artist-1", [bad as any], []));
    await refusal(checkRequestPhotos(db, "artist-1", "nope" as any, []));
  });

  it("refuses scripts and data URLs", async () => {
    await refusal(
      checkRequestPhotos(db, "artist-1", ["javascript:alert(1)"], [])
    );
    await refusal(
      checkRequestPhotos(
        db,
        "artist-1",
        ["data:image/svg+xml;base64,PHN2Zz4="],
        []
      )
    );
  });

  it("accepts no photos at all", async () => {
    await expect(checkRequestPhotos(db, "artist-1", [], [])).resolves.toEqual({
      referenceUrls: [],
      placementUrls: [],
    });
    expect(queries).toEqual([]);
  });
});
