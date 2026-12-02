import type { Role } from "@/generated/prisma/enums";

/**
 * Active Directory over LDAP, the pure parts (decision 34): filter escaping, objectGUID, account
 * flags and the group → role mapping. No network; unit tested.
 */

/** Escapes a value for an LDAP search filter (RFC 4515). */
export function escapeFilter(value: string): string {
  return value.replace(/[\\*()\0]/g, (c) => `\\${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

/**
 * The account name someone typed, as AD knows it: "jsmith", "jsmith@corp.example" (UPN or email),
 * or "CORP\jsmith" (the domain part is dropped).
 */
export function normalizeLogin(input: string): string {
  const t = input.trim();
  const slash = t.indexOf("\\");
  return (slash >= 0 ? t.slice(slash + 1) : t).toLowerCase();
}

/** AD's objectGUID bytes → the usual GUID text (its first three fields are little-endian). */
export function formatGuid(bytes: Buffer): string {
  if (bytes.length !== 16) throw new Error(`objectGUID must be 16 bytes, got ${bytes.length}`);
  const hex = (b: Buffer) => b.toString("hex");
  const rev = (start: number, end: number) => hex(Buffer.from(bytes.subarray(start, end)).reverse());
  return `${rev(0, 4)}-${rev(4, 6)}-${rev(6, 8)}-${hex(bytes.subarray(8, 10))}-${hex(bytes.subarray(10, 16))}`;
}

/** The GUID text → the bytes AD stores (the inverse of formatGuid). */
export function guidBytes(guid: string): Buffer {
  const h = guid.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(h)) throw new Error("Not a GUID");
  const b = Buffer.from(h, "hex");
  return Buffer.concat([
    Buffer.from(b.subarray(0, 4)).reverse(),
    Buffer.from(b.subarray(4, 6)).reverse(),
    Buffer.from(b.subarray(6, 8)).reverse(),
    b.subarray(8),
  ]);
}

/** A filter matching an objectGUID (each byte escaped). */
export const guidFilter = (guid: string) =>
  `(objectGUID=${[...guidBytes(guid)].map((x) => `\\${x.toString(16).padStart(2, "0")}`).join("")})`;

/** userAccountControl's ACCOUNTDISABLE flag. */
export const isDisabled = (userAccountControl: number | string | undefined | null) =>
  (Number(userAccountControl ?? 0) & 0x2) !== 0;

/** DNs compare without case or spaces after commas ("CN=IT Staff, OU=Groups" = "cn=it staff,ou=groups"). */
export const normalizeDn = (dn: string) =>
  dn
    .split(",")
    .map((p) => p.trim())
    .join(",")
    .toLowerCase();

export type RoleGroups = Record<"AGENT" | "KNOWLEDGE_MANAGER" | "APPROVER" | "ADMIN", string[]>;

/** The roles a person's groups give (nested groups already resolved), in a stable order. */
export function rolesFromGroups(groupDns: Iterable<string>, mapping: RoleGroups): Role[] {
  const mine = new Set([...groupDns].map(normalizeDn));
  const roles: Role[] = [];
  for (const role of ["AGENT", "KNOWLEDGE_MANAGER", "APPROVER", "ADMIN"] as const) {
    if (mapping[role].some((dn) => mine.has(normalizeDn(dn)))) roles.push(role);
  }
  return roles;
}

/** Roles that need IT Hub's own authenticator on an LDAP sign-in (decision 34b). */
export const SECOND_FACTOR_ROLES: readonly Role[] = ["AGENT", "KNOWLEDGE_MANAGER", "ADMIN"];
export const needsSecondFactor = (roles: readonly Role[]) => roles.some((r) => SECOND_FACTOR_ROLES.includes(r));

/** The first value of an attribute that may come back as a string, a list or a Buffer. */
export function firstValue(v: unknown): string | undefined {
  const x = Array.isArray(v) ? v[0] : v;
  if (x === undefined || x === null) return undefined;
  return Buffer.isBuffer(x) ? x.toString("utf8") : String(x);
}

export function allValues(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  return (Array.isArray(v) ? v : [v]).map((x) => (Buffer.isBuffer(x) ? x.toString("utf8") : String(x)));
}
