/**
 * Encrypts credentials that suppliers trust us with before they are saved (AES-256-GCM).
 *
 * The key is made from STORE_CREDENTIALS_KEY, any private text of 32 characters or more. Losing or
 * changing it makes everything saved with it unreadable, and those suppliers must connect again.
 * `context` says what a value belongs to: a value copied to another row does not open there.
 */
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";

const PREFIX = "enc:v1:";
const MIN_KEY_LENGTH = 32;

/** Holds neither the value nor the key, so its message is safe to store and log. */
export class SecretBoxError extends Error {
  constructor(readonly problem: "no_key" | "unreadable") {
    super(
      problem === "no_key"
        ? "Saving credentials is not set up."
        : "The saved credentials cannot be opened."
    );
    this.name = "SecretBoxError";
  }
}

const keyText = () => process.env.STORE_CREDENTIALS_KEY?.trim() || "";
export const secretBoxAvailable = (): boolean =>
  keyText().length >= MIN_KEY_LENGTH;

function key(): Buffer {
  if (!secretBoxAvailable()) throw new SecretBoxError("no_key");
  return Buffer.from(
    hkdfSync("sha256", keyText(), "", "tattoi-store-credentials-v1", 32)
  );
}

/** True for a value sealSecret made. Anything else in the column was saved before encryption. */
export const isSealed = (value: string): boolean => value.startsWith("enc:");

export function sealSecret(plain: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return (
    PREFIX +
    [iv, cipher.getAuthTag(), data].map(b => b.toString("base64url")).join(".")
  );
}

export function openSecret(sealed: string, context: string): string {
  const secret = key();
  try {
    if (!sealed.startsWith(PREFIX)) throw new Error("format");
    const [iv, tag, data] = sealed
      .slice(PREFIX.length)
      .split(".")
      .map(part => Buffer.from(part, "base64url"));
    if (iv.length !== 12 || tag.length !== 16) throw new Error("format");
    const decipher = createDecipheriv("aes-256-gcm", secret, iv);
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString(
      "utf8"
    );
  } catch {
    throw new SecretBoxError("unreadable");
  }
}
