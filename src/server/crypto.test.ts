import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { constantTimeEqual, decrypt, encrypt, randomToken, sha256Hex } from "./crypto";

describe("crypto", () => {
  const key = randomBytes(32);

  it("round-trips encrypted values", () => {
    const payload = encrypt("webhook-secret-✓", key);
    expect(payload.startsWith("v1.")).toBe(true);
    expect(payload).not.toContain("webhook-secret");
    expect(decrypt(payload, key)).toBe("webhook-secret-✓");
  });

  it("uses a fresh IV each time", () => {
    expect(encrypt("same", key)).not.toBe(encrypt("same", key));
  });

  it("rejects tampered ciphertext and wrong keys", () => {
    const payload = encrypt("secret", key);
    const parts = payload.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decrypt(parts.join("."), key)).toThrow();
    expect(() => decrypt(payload, randomBytes(32))).toThrow();
  });

  it("hashes and compares tokens", () => {
    const token = randomToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });
});
