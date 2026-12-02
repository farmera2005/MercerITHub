import "server-only";
import {
  Client,
  ConfidentialityRequiredError,
  InvalidCredentialsError,
  StrongAuthRequiredError,
  type Entry,
} from "ldapts";
import type { AdSettings } from "./settings";
import {
  allValues,
  escapeFilter,
  firstValue,
  formatGuid,
  guidFilter,
  isDisabled,
  normalizeDn,
  normalizeLogin,
} from "./ldap-utils";
import { isPlainLdap } from "./schemas";

/**
 * Active Directory over LDAPS (decision 34). A service account reads the directory; a person's
 * password is checked by binding as them on a separate connection. LDAPS trusts the internal CA
 * pasted in Admin → Active Directory; plain ldap:// (unencrypted) is allowed for testing only
 * (decision 35). Never anonymous or empty-password binds (AD would accept an empty password as an
 * anonymous bind).
 */

export interface AdPerson {
  guid: string;
  dn: string;
  username: string;
  upn: string | null;
  email: string | null;
  name: string;
  title: string | null;
  department: string | null;
  office: string | null;
  phone: string | null;
  managerDn: string | null;
  enabled: boolean;
  memberOf: string[];
}

export interface AdGroup {
  guid: string;
  dn: string;
  name: string;
  description: string | null;
  email: string | null;
}

export class AdError extends Error {
  constructor(
    message: string,
    readonly code: "unreachable" | "service_bind" | "tls" | "plain_refused" | "search",
  ) {
    super(message);
  }
}

const PERSON_ATTRS = [
  "objectGUID",
  "sAMAccountName",
  "userPrincipalName",
  "mail",
  "displayName",
  "cn",
  "title",
  "department",
  "physicalDeliveryOfficeName",
  "telephoneNumber",
  "mobile",
  "manager",
  "userAccountControl",
  "memberOf",
];
const GROUP_ATTRS = ["objectGUID", "cn", "name", "description", "mail"];
const PEOPLE = "(&(objectCategory=person)(objectClass=user))";

/** Attributes as AD names them; ldapts keys entries by the requested name. */
const read = (e: Entry, name: string): unknown => {
  const key = Object.keys(e).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? e[key] : undefined;
};

export function toPerson(e: Entry): AdPerson | null {
  const guid = read(e, "objectGUID");
  const username = firstValue(read(e, "sAMAccountName"));
  if (!Buffer.isBuffer(guid) || guid.length !== 16 || !username) return null;
  const email = firstValue(read(e, "mail"))?.toLowerCase() ?? null;
  const upn = firstValue(read(e, "userPrincipalName"))?.toLowerCase() ?? null;
  return {
    guid: formatGuid(guid),
    dn: e.dn,
    username: username.toLowerCase(),
    upn,
    email,
    name: firstValue(read(e, "displayName")) || firstValue(read(e, "cn")) || username,
    title: firstValue(read(e, "title")) ?? null,
    department: firstValue(read(e, "department")) ?? null,
    office: firstValue(read(e, "physicalDeliveryOfficeName")) ?? null,
    phone: firstValue(read(e, "telephoneNumber")) ?? firstValue(read(e, "mobile")) ?? null,
    managerDn: firstValue(read(e, "manager")) ?? null,
    enabled: !isDisabled(firstValue(read(e, "userAccountControl"))),
    memberOf: allValues(read(e, "memberOf")),
  };
}

function toGroup(e: Entry): AdGroup | null {
  const guid = read(e, "objectGUID");
  if (!Buffer.isBuffer(guid) || guid.length !== 16) return null;
  return {
    guid: formatGuid(guid),
    dn: e.dn,
    name: firstValue(read(e, "cn")) || firstValue(read(e, "name")) || e.dn,
    description: firstValue(read(e, "description")) ?? null,
    email: firstValue(read(e, "mail"))?.toLowerCase() ?? null,
  };
}

function newClient(s: AdSettings, url: string) {
  return new Client({
    url,
    timeout: 15_000,
    connectTimeout: 5_000,
    ...(isPlainLdap(url)
      ? {}
      : { tlsOptions: { minVersion: "TLSv1.2", ...(s.caCertificate ? { ca: [s.caCertificate] } : {}) } }),
  });
}

/** Why a domain controller couldn't be used, in words an Admin can act on. Exported for tests. */
export function describe(err: unknown, url: string): AdError {
  const e = err as { code?: string; message?: string };
  const msg = e?.message ?? String(err);
  if (err instanceof InvalidCredentialsError)
    return new AdError("The service account's DN or password was refused.", "service_bind");
  // AD's "LDAP server signing requirements" (and channel binding) refuse password binds over
  // plain LDAP with strongerAuthRequired (8) or confidentialityRequired (13).
  if (err instanceof StrongAuthRequiredError || err instanceof ConfidentialityRequiredError)
    return new AdError(
      `${url}: the domain controller refuses password sign-ins over plain LDAP (it requires signing or encryption). Use ldaps://.`,
      "plain_refused",
    );
  if (/certificate|self[- ]signed|unable to verify|CERT_|altname/i.test(`${e.code} ${msg}`))
    return new AdError(
      `${url}: the domain controller's certificate isn't trusted (${msg}). Paste your internal root CA.`,
      "tls",
    );
  return new AdError(`${url}: ${msg}`, "unreachable");
}

export interface AdConnection {
  /** The person someone typed (account name, UPN or email), or null. */
  findPerson(login: string): Promise<AdPerson | null>;
  findPersonByGuid(guid: string): Promise<AdPerson | null>;
  findPersonByEmail(email: string): Promise<AdPerson | null>;
  /** Their password, checked by binding as them (a second connection). */
  verifyPassword(person: AdPerson, password: string): Promise<boolean>;
  /** Every group they're in, nested groups followed (lower-cased DNs). */
  groupsOf(person: Pick<AdPerson, "memberOf">): Promise<Set<string>>;
  /** Everyone in the directory with an email or UPN, a page at a time. */
  listPeople(): Promise<AdPerson[]>;
  searchGroups(q: string): Promise<AdGroup[]>;
  getGroup(guid: string): Promise<AdGroup | null>;
  getGroupByDn(dn: string): Promise<AdGroup | null>;
  /** The domain controller that answered. */
  url: string;
}

/**
 * Connects as the service account to the first domain controller that answers, runs `fn`, and
 * disconnects. Throws AdError when none can be used.
 */
export async function withAd<T>(s: AdSettings, fn: (ad: AdConnection) => Promise<T>): Promise<T> {
  if (!s.urls.length || !s.bindDn || !s.bindPassword)
    throw new AdError("Active Directory isn't set up.", "unreachable");
  let client: Client | null = null;
  let used = "";
  let last: AdError | null = null;
  for (const url of s.urls) {
    const c = newClient(s, url);
    try {
      await c.bind(s.bindDn, s.bindPassword);
      client = c;
      used = url;
      break;
    } catch (err) {
      last = describe(err, url);
      await c.unbind().catch(() => undefined);
      if (last.code === "service_bind") break; // the same account fails on every DC
    }
  }
  if (!client) throw last ?? new AdError("No domain controller answered.", "unreachable");
  const c = client;

  const search = async (base: string, filter: string, attributes: string[], scope: "sub" | "base" = "sub") => {
    try {
      const r = await c.search(base, {
        scope,
        filter,
        attributes,
        explicitBufferAttributes: ["objectGUID"],
        ...(scope === "sub" ? { paged: { pageSize: 500 } } : {}),
      });
      return r.searchEntries;
    } catch (err) {
      const code = (err as { code?: number }).code;
      if (code === 32) return []; // noSuchObject
      throw new AdError(`Searching AD failed: ${(err as Error).message}`, "search");
    }
  };
  const one = async (filter: string) => {
    const found = (await search(s.baseDn, `(&${PEOPLE}${filter})`, PERSON_ATTRS)).map(toPerson).filter(Boolean);
    return found.length === 1 ? found[0]! : null;
  };

  // Group → its parent groups, memoized for the whole connection (a sync asks for the same ones).
  const parents = new Map<string, string[]>();
  const parentsOf = async (dn: string): Promise<string[]> => {
    const key = normalizeDn(dn);
    if (!parents.has(key)) {
      const [g] = await search(dn, "(objectClass=group)", ["memberOf"], "base");
      parents.set(key, g ? allValues(read(g, "memberOf")) : []);
    }
    return parents.get(key)!;
  };

  const ad: AdConnection = {
    url: used,
    async findPerson(login) {
      const name = normalizeLogin(login);
      if (!name) return null;
      const v = escapeFilter(name);
      return one(`(|(sAMAccountName=${v})(userPrincipalName=${v})(mail=${v}))`);
    },
    findPersonByGuid: (guid) => one(guidFilter(guid)),
    findPersonByEmail(email) {
      const v = escapeFilter(email.trim().toLowerCase());
      return one(`(|(mail=${v})(userPrincipalName=${v}))`);
    },
    async verifyPassword(person, password) {
      if (!password) return false; // an empty password would be an anonymous bind, which AD accepts
      const u = newClient(s, used);
      try {
        await u.bind(person.dn, password);
        return true;
      } catch (err) {
        if (err instanceof InvalidCredentialsError) return false;
        throw describe(err, used);
      } finally {
        await u.unbind().catch(() => undefined);
      }
    },
    async groupsOf(person) {
      const seen = new Set<string>();
      const queue = [...person.memberOf];
      while (queue.length && seen.size < 500) {
        const dn = queue.shift()!;
        const key = normalizeDn(dn);
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push(...(await parentsOf(dn)));
      }
      return seen;
    },
    async listPeople() {
      const entries = await search(s.baseDn, `(&${PEOPLE}(|(mail=*)(userPrincipalName=*)))`, PERSON_ATTRS);
      return entries.map(toPerson).filter((p): p is AdPerson => !!p);
    },
    async searchGroups(q) {
      const v = escapeFilter(q.trim());
      if (!v) return [];
      const entries = await search(s.baseDn, `(&(objectClass=group)(|(cn=*${v}*)(name=*${v}*)))`, GROUP_ATTRS);
      return entries
        .map(toGroup)
        .filter((g): g is AdGroup => !!g)
        .slice(0, 25);
    },
    async getGroup(guid) {
      const [g] = await search(s.baseDn, `(&(objectClass=group)${guidFilter(guid)})`, GROUP_ATTRS);
      return g ? toGroup(g) : null;
    },
    async getGroupByDn(dn) {
      const [g] = await search(dn, "(objectClass=group)", GROUP_ATTRS, "base");
      return g ? toGroup(g) : null;
    },
  };

  try {
    return await fn(ad);
  } finally {
    await c.unbind().catch(() => undefined);
  }
}
