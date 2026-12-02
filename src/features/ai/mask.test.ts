import { describe, expect, it } from "vitest";
import { maskSecrets } from "./mask";

const masked = (s: string) => maskSecrets(s).text;

describe("maskSecrets: what is masked", () => {
  it("passwords given with a label, in the forms IT people write them", () => {
    expect(masked("Local admin password: Harvest#2026")).toBe("Local admin password: [masked password]");
    expect(masked("pwd=Sc4le!House;")).toBe("pwd=[masked password];");
    expect(masked("The Wi-Fi key: GrainBin99 for the guest network")).toBe(
      "The Wi-Fi key: [masked password] for the guest network",
    );
    expect(masked("Password is 'tractor'")).toBe("Password is '[masked password]'");
    expect(masked("temp password was Welcome123!")).toBe("temp password was [masked password]");
    expect(masked("PIN: 4821")).toBe("PIN: [masked password]");
    expect(masked("Server=sql01;User Id=svc;Password=S3cret!;")).toBe(
      "Server=sql01;User Id=svc;Password=[masked password];",
    );
  });

  it("credentials in URLs", () => {
    expect(masked("Use ftp://scaleuser:Wh3at2026@10.4.1.20/out")).toBe(
      "Use ftp://scaleuser:[masked password]@10.4.1.20/out",
    );
  });

  it("private keys, API keys and tokens", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1b2\n-----END RSA PRIVATE KEY-----";
    expect(masked(`Key:\n${pem}\nDone`)).toBe("Key:\n[masked private key]\nDone");
    expect(masked("AWS key AKIAIOSFODNN7EXAMPLE leaked")).toBe("AWS key [masked key] leaked");
    expect(masked("token ghp_abcdefghijklmnopqrstuvwxyz0123456789")).toContain("[masked key]");
    expect(masked("Authorization: Bearer abcdefghijklmnop1234567890")).toBe("Authorization: Bearer [masked key]");
    expect(masked("client secret = 8Q~kd9dK2l_Ab3xYz.0123456789abcd")).toBe("client secret = [masked key]");
    expect(masked("IT Hub token ith_ab12cd34_0123456789abcdefghij")).toBe("IT Hub token [masked key]");
  });

  it("card numbers (Luhn-checked) and SSN-like numbers", () => {
    expect(masked("Card 4111 1111 1111 1111 declined")).toBe("Card [masked card number] declined");
    expect(masked("card 4111-1111-1111-1111")).toBe("card [masked card number]");
    expect(masked("SSN 123-45-6789 on the form")).toBe("SSN [masked SSN] on the form");
  });

  it("counts what it masked and says which kinds, never the values", () => {
    const r = maskSecrets("password: Harvest#2026 and card 4111111111111111");
    expect(r.count).toBe(2);
    expect(r.kinds.sort()).toEqual(["card number", "password"]);
    expect(JSON.stringify(r.kinds)).not.toContain("Harvest");
  });
});

describe("maskSecrets: what stays", () => {
  const unchanged = [
    "My password is not working since the update.",
    "Password reset needed for jsmith.",
    "password: expired, please reset",
    "The password was changed yesterday.",
    "Ping 10.4.1.20 and 192.168.0.1; MAC 00:1A:2B:3C:4D:5E.",
    "Call 419-555-0187 or ext. 2210.",
    "Ticket INC-000123 and REQ-004512.",
    "GUID 3f2504e0-4f89-11d3-9a0c-0305e82c3301 in the event log.",
    "Serial 1234567890123 on the scale head.", // fails Luhn
    "Version 10.0.19045.3803, build 2026-11-30.",
    "Open the token ring settings.",
    "Secret Santa list is on the shared drive.",
  ];
  for (const text of unchanged)
    it(text, () => {
      expect(maskSecrets(text)).toEqual({ text, count: 0, kinds: [] });
    });
});
