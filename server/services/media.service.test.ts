// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const r2 = vi.hoisted(() => ({
  sent: [] as { Key: string; ContentType: string; Body: Buffer }[],
  presigned: [] as { key: string; contentType: string }[],
}));
vi.mock("../lib/r2", () => ({
  BUCKET_NAME: "bucket",
  r2Client: {
    send: vi.fn(async (command: { input: any }) => {
      r2.sent.push(command.input);
      return {};
    }),
  },
  getPublicUrl: (key: string) => `https://pub-test.r2.dev/${key}`,
  generateObjectKey: (folder: string) => `${folder}/generated.bin`,
  getPresignedUploadUrl: vi.fn(async (key: string, contentType: string) => {
    r2.presigned.push({ key, contentType });
    return {
      uploadUrl: "https://signed.example/put",
      publicUrl: `https://pub-test.r2.dev/${key}`,
      key,
    };
  }),
}));

import {
  detectRequestImageType,
  MediaService,
  MediaUploadError,
  REQUEST_IMAGE_MAX_BYTES,
} from "./media.service";
import { uploadRouter } from "../routers/upload";
import { TRPCError } from "@trpc/server";

const bytes = (...parts: (number[] | string)[]) =>
  Buffer.concat(
    parts.map(part =>
      typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part)
    )
  );
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10], "JFIF", [0, 1, 2, 3]);
const PNG = bytes(
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  [0, 0, 0, 0x0d],
  "IHDR"
);
const WEBP = bytes("RIFF", [0x24, 0, 0, 0], "WEBPVP8 ", [0, 0, 0, 0]);
const GIF = bytes("GIF89a", [1, 0, 1, 0, 0, 0, 0]);
// The first 24 bytes of a photo taken on an iPhone (HEIF Image Format).
const IPHONE_HEIC = bytes(
  [0, 0, 0, 0x18],
  "ftypheic",
  [0, 0, 0, 0],
  "mif1heic"
);
// Some phones and editors write mif1 as the major brand.
const MIF1_HEIF = bytes(
  [0, 0, 0, 0x1c],
  "ftypmif1",
  [0, 0, 0, 0],
  "mif1heicmiaf"
);
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
);
const HTML = Buffer.from(
  "<html><script>alert(document.cookie)</script></html>"
);

const dataUrl = (mime: string, body: Buffer) =>
  `data:${mime};base64,${body.toString("base64")}`;

async function refused(run: Promise<unknown>) {
  const error = await run.then(
    () => null,
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(MediaUploadError);
  expect(r2.sent).toEqual([]);
  return (error as Error).message;
}

beforeEach(() => {
  r2.sent = [];
  r2.presigned = [];
});

describe("MediaService.saveRequestImage", () => {
  it.each([
    ["image/jpeg", JPEG, "jpg", "image/jpeg"],
    ["image/png", PNG, "png", "image/png"],
    ["image/webp", WEBP, "webp", "image/webp"],
    ["image/gif", GIF, "gif", "image/gif"],
    ["image/heic", IPHONE_HEIC, "heic", "image/heic"],
    ["image/heif", MIF1_HEIF, "heif", "image/heif"],
  ])(
    "keeps a %s photo under requests/ with the detected extension",
    async (mime, body, ext, contentType) => {
      const url = await MediaService.saveRequestImage(dataUrl(mime, body));
      expect(r2.sent).toHaveLength(1);
      const [put] = r2.sent;
      expect(put.Key).toMatch(new RegExp(`^requests/[0-9a-f-]{36}\\.${ext}$`));
      expect(put.ContentType).toBe(contentType);
      expect(Buffer.compare(put.Body, body)).toBe(0);
      expect(url).toBe(`https://pub-test.r2.dev/${put.Key}`);
    }
  );

  it("accepts a real iPhone HEIC header declared as heic or heif", async () => {
    await MediaService.saveRequestImage(dataUrl("image/heic", IPHONE_HEIC));
    await MediaService.saveRequestImage(
      IPHONE_HEIC.toString("base64"),
      "image/heif"
    );
    expect(r2.sent.map(put => put.ContentType)).toEqual([
      "image/heic",
      "image/heic",
    ]);
  });

  it("takes the extension and type from the bytes, not from the declaration", async () => {
    await MediaService.saveRequestImage(JPEG.toString("base64"));
    await MediaService.saveRequestImage(
      JPEG.toString("base64"),
      "application/octet-stream"
    );
    await MediaService.saveRequestImage(dataUrl("image/jpg", JPEG));
    for (const put of r2.sent) {
      expect(put.Key).toMatch(/^requests\/[0-9a-f-]{36}\.jpg$/);
      expect(put.ContentType).toBe("image/jpeg");
    }
  });

  it("refuses SVG whether declared or not", async () => {
    await refused(MediaService.saveRequestImage(dataUrl("image/svg+xml", SVG)));
    await refused(MediaService.saveRequestImage(SVG.toString("base64")));
    await refused(
      MediaService.saveRequestImage(dataUrl("image/png", SVG), "image/png")
    );
  });

  it("refuses a PNG declared as JPEG", async () => {
    const message = await refused(
      MediaService.saveRequestImage(dataUrl("image/jpeg", PNG))
    );
    expect(message).toBe("Choose a JPEG, PNG, WebP, HEIC or GIF photo.");
    await refused(
      MediaService.saveRequestImage(PNG.toString("base64"), "image/jpeg")
    );
  });

  it("refuses an HTML body declared as image/png", async () => {
    await refused(MediaService.saveRequestImage(dataUrl("image/png", HTML)));
    await refused(
      MediaService.saveRequestImage(HTML.toString("base64"), "image/png")
    );
  });

  it("refuses when the data: URL and the declared type disagree", async () => {
    await refused(
      MediaService.saveRequestImage(dataUrl("image/png", PNG), "image/gif")
    );
  });

  it("refuses an ftyp box of a type that is not a photo", async () => {
    const video = bytes([0, 0, 0, 0x18], "ftypisom", [0, 0, 0, 0], "isomavc1");
    await refused(MediaService.saveRequestImage(video.toString("base64")));
  });

  it("refuses 10 MB and 1 byte, and keeps exactly 10 MB", async () => {
    const tooBig = Buffer.alloc(REQUEST_IMAGE_MAX_BYTES + 1);
    PNG.copy(tooBig);
    const message = await refused(
      MediaService.saveRequestImage(dataUrl("image/png", tooBig))
    );
    expect(message).toBe("Choose photos smaller than 10 MB each.");

    const justRight = Buffer.alloc(REQUEST_IMAGE_MAX_BYTES);
    PNG.copy(justRight);
    await MediaService.saveRequestImage(dataUrl("image/png", justRight));
    expect(r2.sent[0].Body.length).toBe(REQUEST_IMAGE_MAX_BYTES);
  });

  it("refuses empty or unreadable bodies", async () => {
    await refused(MediaService.saveRequestImage(""));
    await refused(MediaService.saveRequestImage("data:image/png;base64,"));
    await refused(MediaService.saveRequestImage("data:image/png,not-base64"));
    await refused(MediaService.saveRequestImage("<<not base64>>"));
  });
});

describe("detectRequestImageType", () => {
  it("reads the magic bytes", () => {
    expect(detectRequestImageType(JPEG)?.mime).toBe("image/jpeg");
    expect(detectRequestImageType(PNG)?.mime).toBe("image/png");
    expect(detectRequestImageType(WEBP)?.mime).toBe("image/webp");
    expect(detectRequestImageType(GIF)?.mime).toBe("image/gif");
    expect(detectRequestImageType(IPHONE_HEIC)?.mime).toBe("image/heic");
    expect(detectRequestImageType(MIF1_HEIF)?.mime).toBe("image/heif");
    expect(detectRequestImageType(SVG)).toBeNull();
    expect(detectRequestImageType(Buffer.from("RIFF0000AVI "))).toBeNull();
  });
});

describe("MediaService.isValidType", () => {
  it("allows images and videos but never SVG", () => {
    for (const type of ["image/png", "image/jpeg", "video/mp4", "image/heic"])
      expect(MediaService.isValidType(type)).toBe(true);
    for (const type of [
      "image/svg+xml",
      "IMAGE/SVG+XML",
      " image/svg+xml; charset=utf-8",
      "image/svg",
      "text/html",
      "application/xhtml+xml",
      "image/png, text/html",
      "",
    ])
      expect(MediaService.isValidType(type)).toBe(false);
  });
});

describe("MediaService.saveBase64", () => {
  it("never stores SVG, even when a data: URL inside the body names it", async () => {
    await refused(
      MediaService.saveBase64(dataUrl("image/svg+xml", SVG), "logo.svg")
    );
    await refused(
      MediaService.saveBase64(SVG.toString("base64"), "x.svg", "image/svg+xml")
    );
  });

  it("stores an allowed type with a plain extension under uploads/", async () => {
    await MediaService.saveBase64(dataUrl("image/png", PNG), "a.p<n>g");
    expect(r2.sent[0].Key).toMatch(/^uploads\/[0-9a-f-]{36}\.png$/);
    expect(r2.sent[0].ContentType).toBe("image/png");
  });
});

describe("signed-in uploads", () => {
  const caller = () =>
    uploadRouter.createCaller({
      user: { id: "artist-1", role: "artist" },
      req: {},
      res: {},
    } as any);
  async function badRequest(run: Promise<unknown>) {
    const error = await run.then(
      () => null,
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(TRPCError);
    expect((error as TRPCError).code).toBe("BAD_REQUEST");
    expect(r2.sent).toEqual([]);
    expect(r2.presigned).toEqual([]);
  }

  it("refuses to presign SVG and signs the bare checked type", async () => {
    await badRequest(
      caller().getUploadUrl({
        filename: "logo.svg",
        contentType: "image/svg+xml",
      })
    );
    await badRequest(
      caller().getUploadUrl({
        filename: "logo.png",
        contentType: "Image/SVG+xml; charset=utf-8",
      })
    );
    const result = await caller().getUploadUrl({
      filename: "me.jpg",
      contentType: "IMAGE/JPEG; q=1",
      folder: "avatars",
    });
    expect(result.key).toBe("avatars/generated.bin");
    expect(r2.presigned).toEqual([
      { key: "avatars/generated.bin", contentType: "image/jpeg" },
    ]);
  });

  it("refuses a folder that is not one plain name", async () => {
    for (const folder of ["../secrets", "a/b", "", "x".repeat(51)])
      await badRequest(
        caller().getUploadUrl({
          filename: "a.jpg",
          contentType: "image/jpeg",
          folder,
        })
      );
  });

  it("refuses SVG through the base64 upload, however it is named", async () => {
    await badRequest(
      caller().uploadImage({ base64: dataUrl("image/svg+xml", SVG) })
    );
    await badRequest(
      caller().uploadImage({
        fileData: SVG.toString("base64"),
        contentType: "image/svg+xml",
      })
    );
    // a second data: URL hidden behind the first one
    await badRequest(
      caller().uploadImage({
        base64: `data:image/png;base64,${dataUrl("image/svg+xml", SVG)}`,
      })
    );
  });

  it("still stores an ordinary photo", async () => {
    const result = await caller().uploadImage({
      base64: dataUrl("image/png", PNG),
      filename: "photo.png",
      folder: "portfolio",
    });
    expect(result.success).toBe(true);
    expect(r2.sent[0].ContentType).toBe("image/png");
  });
});
