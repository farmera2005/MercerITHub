import "server-only";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { readSecret } from "./config";

const ALGO = "aes-256-gcm";
const VERSION = "v1";

function appKey(): Buffer {
  const raw = readSecret("app_encryption_key");
  if (!raw) throw new Error("app_encryption_key secret is not configured");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("app_encryption_key must be 32 bytes, base64-encoded");
  return key;
}

/** Encrypts a value at rest (webhook secrets, TOTP secrets). Output: v1.<iv>.<tag>.<ciphertext> (base64url). */
export function encrypt(plaintext: string, key: Buffer = appKey()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

export function decrypt(payload: string, key: Buffer = appKey()): string {
  const [version, iv, tag, ct] = payload.split(".");
  if (version !== VERSION || !iv || !tag || ct === undefined) throw new Error("Unrecognised encrypted payload");
  const decipher = createDecipheriv(ALGO, key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}

/**
 * A MAC over a value IT Hub hands out and reads back (the Teams tab's session cookie), with a key
 * derived from the app key for that purpose only.
 */
export function mac(purpose: string, data: string, key: Buffer = appKey()): string {
  const derived = Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), `ithub:${purpose}`, 32));
  return createHmac("sha256", derived).update(data).digest("base64url");
}

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

/** URL-safe random token, e.g. for API tokens and one-time links. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
