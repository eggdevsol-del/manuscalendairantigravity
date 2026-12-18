import { randomUUID } from "crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { r2Client, BUCKET_NAME, getPublicUrl } from "../lib/r2";

/** A refusal from an upload check whose message can be shown to the person. */
export class MediaUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MediaUploadError";
  }
}

export const REQUEST_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const REQUEST_IMAGE_TOO_BIG = "Choose photos smaller than 10 MB each.";
export const REQUEST_IMAGE_NOT_A_PHOTO =
  "Choose a JPEG, PNG, WebP, HEIC or GIF photo.";
export const REQUEST_IMAGE_UNREADABLE =
  "That photo could not be read. Try choosing it again.";
export const INVALID_UPLOAD_TYPE =
  "Invalid file type. Only images and videos are allowed.";

type RequestImageType = {
  mime: string;
  ext: string;
  /** heic and heif are one family: either declared name matches either. */
  family: string;
};

const HEIC: RequestImageType = {
  mime: "image/heic",
  ext: "heic",
  family: "heif",
};
const HEIF: RequestImageType = {
  mime: "image/heif",
  ext: "heif",
  family: "heif",
};
const REQUEST_IMAGE_TYPES: Record<string, RequestImageType> = {
  "image/jpeg": { mime: "image/jpeg", ext: "jpg", family: "jpeg" },
  "image/png": { mime: "image/png", ext: "png", family: "png" },
  "image/webp": { mime: "image/webp", ext: "webp", family: "webp" },
  "image/gif": { mime: "image/gif", ext: "gif", family: "gif" },
  "image/heic": HEIC,
  "image/heif": HEIF,
};
// Names some browsers and phones use for the same types.
const DECLARED_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/heic-sequence": "image/heic",
  "image/heif-sequence": "image/heif",
};
// A declared type that says nothing; the bytes decide.
const UNDECLARED = new Set(["", "application/octet-stream"]);

/** Lower-case "type/subtype" with any parameters removed. */
function bareMime(value: string | undefined | null): string {
  return (value ?? "").split(";")[0].trim().toLowerCase();
}

/** The photo type its first bytes prove, or null. */
export function detectRequestImageType(bytes: Buffer): RequestImageType | null {
  const ascii = (start: number, end: number) =>
    bytes.subarray(start, end).toString("latin1");
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return REQUEST_IMAGE_TYPES["image/jpeg"];
  if (
    bytes.length >= 8 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return REQUEST_IMAGE_TYPES["image/png"];
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP")
    return REQUEST_IMAGE_TYPES["image/webp"];
  if (bytes.length >= 6 && ascii(0, 4) === "GIF8")
    return REQUEST_IMAGE_TYPES["image/gif"];
  if (bytes.length >= 12 && ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (brand === "heic" || brand === "heix") return HEIC;
    if (brand === "mif1" || brand === "msf1") return HEIF;
  }
  return null;
}

export class MediaService {
  /**
   * Save a photo sent with a booking request (public or signed in).
   * Only JPEG, PNG, WebP, HEIC/HEIF and GIF are kept, proved by their first
   * bytes; a declared type has to agree with them. The key and Content-Type
   * come from the detected type, never from the caller, so nothing that a
   * browser would run (SVG, HTML) is ever stored on the public media host.
   *
   * @param base64OrDataUrl raw base64 or a data: URL
   * @param declaredMime the type the caller says it is (optional)
   * @returns the public URL of the stored photo
   * @throws MediaUploadError with words that can be shown to the person
   */
  static async saveRequestImage(
    base64OrDataUrl: string,
    declaredMime?: string
  ): Promise<string> {
    if (typeof base64OrDataUrl !== "string" || !base64OrDataUrl)
      throw new MediaUploadError(REQUEST_IMAGE_UNREADABLE);

    let data = base64OrDataUrl;
    const declared: string[] = [];
    if (declaredMime !== undefined) declared.push(bareMime(declaredMime));
    if (data.startsWith("data:")) {
      const comma = data.indexOf(",");
      const header = comma === -1 ? "" : data.slice(5, comma);
      const parts = header.split(";").map(part => part.trim().toLowerCase());
      if (comma === -1 || !parts.includes("base64"))
        throw new MediaUploadError(REQUEST_IMAGE_UNREADABLE);
      declared.push(bareMime(parts[0]));
      data = data.slice(comma + 1);
    }

    // Size is judged before decoding so a huge body is never decoded.
    data = data.replace(/\s+/g, "");
    const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    const decodedLength = Math.floor((data.length * 3) / 4) - padding;
    if (decodedLength > REQUEST_IMAGE_MAX_BYTES)
      throw new MediaUploadError(REQUEST_IMAGE_TOO_BIG);
    if (!data || data.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data))
      throw new MediaUploadError(REQUEST_IMAGE_UNREADABLE);

    const buffer = Buffer.from(data, "base64");
    if (buffer.length > REQUEST_IMAGE_MAX_BYTES)
      throw new MediaUploadError(REQUEST_IMAGE_TOO_BIG);
    if (buffer.length === 0)
      throw new MediaUploadError(REQUEST_IMAGE_UNREADABLE);

    const detected = detectRequestImageType(buffer);
    if (!detected) throw new MediaUploadError(REQUEST_IMAGE_NOT_A_PHOTO);
    for (const name of declared) {
      if (UNDECLARED.has(name)) continue;
      const known = REQUEST_IMAGE_TYPES[DECLARED_ALIASES[name] ?? name];
      if (!known || known.family !== detected.family)
        throw new MediaUploadError(REQUEST_IMAGE_NOT_A_PHOTO);
    }

    const key = `requests/${randomUUID()}.${detected.ext}`;
    await r2Client.send(
      new PutObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key,
        Body: buffer,
        ContentType: detected.mime,
      })
    );
    return getPublicUrl(key);
  }

  /**
   * Save a base64 string by uploading to Cloudflare R2.
   * Returns the public CDN URL.
   *
   * @param base64Data content of the file (can be raw base64 or Data URL)
   * @param filename original filename
   * @param mimeType optional mime type if not using Data URL
   * @returns public URL on R2 CDN
   */
  static async saveBase64(
    base64Data: string,
    filename: string,
    mimeType?: string
  ): Promise<string> {
    let data = base64Data;
    let actualMimeType = mimeType;

    // Extract pattern: data:image/png;base64,....
    const matches = base64Data.match(/^data:([^;]+);base64,(.+)$/);

    if (matches && matches.length === 3) {
      actualMimeType = matches[1];
      data = matches[2];
    } else if (base64Data.includes(";base64,")) {
      // Handle cases where more complex metadata might be present
      const parts = base64Data.split(";base64,");
      data = parts[1];
      if (!actualMimeType) {
        const mimeMatch = parts[0].match(/data:(.+)/);
        if (mimeMatch) actualMimeType = mimeMatch[1];
      }
    }

    if (!actualMimeType) {
      actualMimeType = "image/png";
    }

    // Whatever named the type (argument or data: URL), only an allowed
    // image or video type is ever stored; SVG never is.
    const storedType = MediaService.normaliseType(actualMimeType);
    if (!storedType) throw new MediaUploadError(INVALID_UPLOAD_TYPE);

    const buffer = Buffer.from(data, "base64");
    const typedExt = filename.includes(".")
      ? filename.split(".").pop()?.toLowerCase()
      : undefined;
    const subtype = storedType.split("/")[1].replace(/[^a-z0-9]/g, "");
    const ext =
      typedExt && /^[a-z0-9]{1,10}$/.test(typedExt)
        ? typedExt
        : subtype.slice(0, 10) || "png";
    const key = `uploads/${randomUUID()}.${ext}`;

    // Upload to R2
    const command = new PutObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
      Body: buffer,
      ContentType: storedType,
    });

    await r2Client.send(command);

    return getPublicUrl(key);
  }

  /**
   * Validate file type (image or video, never SVG)
   */
  static isValidType(mimeType: string): boolean {
    const type = MediaService.normaliseType(mimeType);
    return type !== null;
  }

  /**
   * The bare "image/x" or "video/x" type to store, or null when the type is
   * not allowed. SVG is refused because a browser runs scripts inside it,
   * which on the public media host would be stored cross-site scripting.
   */
  static normaliseType(mimeType: string | undefined | null): string | null {
    if (typeof mimeType !== "string") return null;
    const type = bareMime(mimeType);
    if (!/^(image|video)\/[a-z0-9][a-z0-9.+-]{0,99}$/.test(type)) return null;
    if (type.includes("svg") || type.includes("xml") || type.includes("html"))
      return null;
    return type;
  }
}
