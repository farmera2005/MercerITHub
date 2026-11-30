import { describe, expect, it } from "vitest";
import { cidrList, clientIp, ipInList } from "./net";

describe("cidrList / ipInList", () => {
  const list = cidrList(["10.20.0.0/16", "192.168.1.5", "fd00::/8"]);

  it("matches subnets, single addresses and IPv6", () => {
    expect(ipInList("10.20.3.4", list)).toBe(true);
    expect(ipInList("192.168.1.5", list)).toBe(true);
    expect(ipInList("fd12::1", list)).toBe(true);
  });

  it("handles IPv4-mapped IPv6 addresses", () => {
    expect(ipInList("::ffff:10.20.9.9", list)).toBe(true);
  });

  it("rejects everything else", () => {
    expect(ipInList("10.21.0.1", list)).toBe(false);
    expect(ipInList("192.168.1.6", list)).toBe(false);
    expect(ipInList(undefined, list)).toBe(false);
    expect(ipInList("not-an-ip", list)).toBe(false);
    expect(ipInList("10.20.0.1", cidrList([]))).toBe(false);
  });
});

describe("clientIp", () => {
  it("takes the left-most X-Forwarded-For entry", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "10.1.1.1, 172.18.0.2" }))).toBe("10.1.1.1");
  });
  it("falls back to X-Real-IP, then undefined", () => {
    expect(clientIp(new Headers({ "x-real-ip": "10.2.2.2" }))).toBe("10.2.2.2");
    expect(clientIp(new Headers())).toBeUndefined();
  });
});
