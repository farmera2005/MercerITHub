import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, newTotpSecret, stepOf, totpAt, totpUri, verifyTotp } from "./totp";

// RFC 6238 appendix B: the SHA1 secret is the ASCII "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP", () => {
  it("matches the RFC 6238 test vectors (8 digits)", () => {
    expect(totpAt(RFC_SECRET, stepOf(new Date(59_000)), 8)).toBe("94287082");
    expect(totpAt(RFC_SECRET, stepOf(new Date(1111111109_000)), 8)).toBe("07081804");
    expect(totpAt(RFC_SECRET, stepOf(new Date(1234567890_000)), 8)).toBe("89005924");
    expect(totpAt(RFC_SECRET, stepOf(new Date(2000000000_000)), 8)).toBe("69279037");
  });

  it("round-trips base32", () => {
    const b = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 7]);
    expect(base32Decode(base32Encode(b))).toEqual(b);
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(newTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });

  it("accepts the current code and one step either side, nothing else", () => {
    const secret = newTotpSecret();
    const at = new Date("2026-12-02T12:00:10Z");
    const now = stepOf(at);
    expect(verifyTotp(secret, totpAt(secret, now), at)).toBe(now);
    expect(verifyTotp(secret, totpAt(secret, now - 1), at)).toBe(now - 1);
    expect(verifyTotp(secret, totpAt(secret, now + 1), at)).toBe(now + 1);
    expect(verifyTotp(secret, totpAt(secret, now - 2), at)).toBeNull();
    expect(verifyTotp(secret, "12345", at)).toBeNull();
    expect(verifyTotp(secret, "abcdef", at)).toBeNull();
    expect(verifyTotp(secret, ` ${totpAt(secret, now).slice(0, 3)} ${totpAt(secret, now).slice(3)} `, at)).toBe(now);
  });

  it("makes the otpauth URI authenticator apps scan", () => {
    expect(totpUri("Mercer Landmark IT Hub", "agent@ithub.test", "ABC")).toBe(
      "otpauth://totp/Mercer%20Landmark%20IT%20Hub%3Aagent%40ithub.test?secret=ABC&issuer=Mercer+Landmark+IT+Hub&algorithm=SHA1&digits=6&period=30",
    );
  });
});
