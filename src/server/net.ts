import { BlockList, isIP } from "node:net";

/** Parses "10.0.0.0/8, 192.168.1.5" into a BlockList (IPv4 and IPv6). */
export function cidrList(cidrs: readonly string[]): BlockList {
  const list = new BlockList();
  for (const raw of cidrs) {
    const [addr, prefix] = raw.trim().split("/");
    if (!addr) continue;
    const family = isIP(addr) === 6 ? "ipv6" : "ipv4";
    if (prefix === undefined) list.addAddress(addr, family);
    else list.addSubnet(addr, Number(prefix), family);
  }
  return list;
}

export function ipInList(ip: string | undefined, list: BlockList): boolean {
  if (!ip) return false;
  const normalised = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  const family = isIP(normalised);
  if (!family) return false;
  return list.check(normalised, family === 6 ? "ipv6" : "ipv4");
}

/**
 * Client IP. In production the web container is reachable only through Caddy on the
 * internal Docker network, and Caddy replaces any client-supplied X-Forwarded-For with the
 * real peer address, so the left-most entry is trustworthy. (Next.js route handlers don't
 * expose the socket peer.)
 */
export function clientIp(headers: Headers): string | undefined {
  const xff = headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]?.trim() || undefined;
  return headers.get("x-real-ip") ?? undefined;
}

/**
 * The request came from Cloudflare, through the tunnel (decision 44). Caddy refuses these headers
 * on its normal listener (421), so requests from inside the network never carry them; a client
 * that sends them anyway only loses break-glass.
 */
export function viaCloudflare(headers: Headers): boolean {
  return headers.has("cf-connecting-ip") || headers.has("cf-ray");
}
