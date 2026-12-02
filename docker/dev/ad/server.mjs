// Local stand-in for on-prem Active Directory over LDAPS, for development and automated tests ONLY
// (decision 34). Never deployed.
//
//   node docker/dev/ad/server.mjs     (LDAPS on AD_PORT, default 4636; HTTP control on AD_HTTP_PORT, 4637;
//                                      plain LDAP on AD_PLAIN_PORT, default AD_PORT + 2, for decision 35)
//
// AD_PLAIN_SIGNING=1 makes the plain listener refuse password binds with strongerAuthRequired, as
// domain controllers do under "LDAP server signing requirements".
//
// At start it makes a throwaway CA and a server certificate for localhost with openssl, so the
// client must trust that CA, as IT Hub must trust the internal CA (Admin → Active Directory).
// GET http://localhost:4637/ca.pem returns it. To reach it from a container (a Docker install),
// set AD_LISTEN=0.0.0.0 and AD_CERT_NAMES to the names it's reached by, e.g. "172.18.0.1".
//
// The directory (DC=ithub,DC=test) mirrors the Entra stand-in's users, AD-shaped: sAMAccountName,
// userPrincipalName, mail, objectGUID (binary), userAccountControl, manager, memberOf (also on
// groups, for nesting). Every person's password is "ithub-test-password"; the service account is
// CN=svc-ithub,OU=Service Accounts,DC=ithub,DC=test with "svc-password". Filters match without case,
// as AD's do. Searching needs a bind, as in AD.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ldap from "ldapjs";
import { USERS } from "../oidc/users.mjs";

const PORT = Number(process.env.AD_PORT ?? 4636);
const HTTP_PORT = Number(process.env.AD_HTTP_PORT ?? 4637);
const PLAIN_PORT = Number(process.env.AD_PLAIN_PORT ?? PORT + 2);
const PLAIN_SIGNING = process.env.AD_PLAIN_SIGNING === "1";
const LISTEN = process.env.AD_LISTEN ?? "127.0.0.1";
const EXTRA_NAMES = (process.env.AD_CERT_NAMES ?? "")
  .split(",")
  .map((n) => n.trim())
  .filter(Boolean)
  .map((n) => (/^[\d.]+$/.test(n) ? `IP:${n}` : `DNS:${n}`));
const BASE = "DC=ithub,DC=test";
export const PASSWORD = "ithub-test-password";
export const SERVICE_DN = `CN=svc-ithub,OU=Service Accounts,${BASE}`;
export const SERVICE_PASSWORD = "svc-password";

// ── Certificates: a throwaway CA and a localhost server certificate
const dir = mkdtempSync(join(tmpdir(), "ithub-ad-"));
const ssl = (...args) => execFileSync("openssl", args, { stdio: "pipe" });
ssl(
  "req",
  "-x509",
  "-newkey",
  "rsa:2048",
  "-nodes",
  "-days",
  "30",
  "-subj",
  "/CN=IT Hub test root CA",
  "-keyout",
  join(dir, "ca.key"),
  "-out",
  join(dir, "ca.pem"),
  "-addext",
  "basicConstraints=critical,CA:TRUE",
  "-addext",
  "keyUsage=critical,keyCertSign,cRLSign",
);
ssl(
  "req",
  "-newkey",
  "rsa:2048",
  "-nodes",
  "-subj",
  "/CN=localhost",
  "-keyout",
  join(dir, "dc.key"),
  "-out",
  join(dir, "dc.csr"),
);
writeFileSync(
  join(dir, "dc.ext"),
  `subjectAltName=${["DNS:localhost", "IP:127.0.0.1", ...EXTRA_NAMES].join(",")}\nextendedKeyUsage=serverAuth\n`,
);
ssl(
  "x509",
  "-req",
  "-in",
  join(dir, "dc.csr"),
  "-CA",
  join(dir, "ca.pem"),
  "-CAkey",
  join(dir, "ca.key"),
  "-CAcreateserial",
  "-days",
  "30",
  "-out",
  join(dir, "dc.pem"),
  "-extfile",
  join(dir, "dc.ext"),
);
const CA = readFileSync(join(dir, "ca.pem"), "utf8");

// ── The directory
const guidOf = (seed) => {
  // Deterministic 16 bytes per object, so IT Hub sees the same objectGUID across restarts.
  return createHash("sha256").update(seed).digest().subarray(0, 16);
};
const entries = new Map(); // lower-case DN → { dn, attributes }
const add = (dn, attributes) => entries.set(dn.toLowerCase(), { dn, attributes });

const groupDn = (cn) => `CN=${cn},OU=Groups,${BASE}`;
const personDn = (cn) => `CN=${cn},OU=People,${BASE}`;
const GROUPS = {
  "IT Staff": ["Alex Agent", "Sam Security", "Help Desk Tier 2"],
  "Help Desk Tier 2": ["Morgan Multirole"], // nested: Morgan is an agent through this group
  "IT Knowledge": ["Kim Knowledge", "Morgan Multirole"],
  "IT Admins": ["Ada Admin"],
  Managers: ["Avery Approver"],
  "IT-Security": ["Sam Security"],
  Everyone: ["Riley Requester", "Alex Agent", "Kim Knowledge", "Ada Admin", "Avery Approver"],
};

const people = Object.entries(USERS)
  .filter(([, u]) => !u.tid && !u.acct) // not the guest or the other tenant's user
  .map(([mail, u]) => ({ mail, name: u.name, sam: mail.split("@")[0], disabled: false }));
people.push({ mail: "former@ithub.test", name: "Fran Former", sam: "former", disabled: true });
people.push({ mail: "nina@ithub.test", name: "Nina Newhire", sam: "nina", disabled: false });

const memberOf = (cn) =>
  Object.entries(GROUPS)
    .filter(([, members]) => members.includes(cn))
    .map(([g]) => groupDn(g));

for (const p of people) {
  add(personDn(p.name), {
    objectClass: ["top", "person", "organizationalPerson", "user"],
    objectCategory: ["person"],
    cn: [p.name],
    displayName: [p.name],
    sAMAccountName: [p.sam],
    userPrincipalName: [p.mail],
    mail: [p.mail],
    title: [
      p.name === "Alex Agent" ? "IT Support Specialist" : p.name === "Nina Newhire" ? "Grain merchandiser" : "Staff",
    ],
    department: [p.sam === "agent" || p.sam === "admin" ? "IT" : "Operations"],
    physicalDeliveryOfficeName: ["Celina"],
    telephoneNumber: ["419-555-0100"],
    userAccountControl: [p.disabled ? "514" : "512"],
    objectGUID: [guidOf(p.mail)],
    memberOf: memberOf(p.name),
    ...(p.sam === "requester" ? { manager: [personDn("Avery Approver")] } : {}),
  });
}
for (const [cn] of Object.entries(GROUPS)) {
  add(groupDn(cn), {
    objectClass: ["top", "group"],
    objectCategory: ["group"],
    cn: [cn],
    name: [cn],
    description: [`The ${cn} group`],
    objectGUID: [guidOf(`group:${cn}`)],
    member: GROUPS[cn].map((m) => (GROUPS[m] ? groupDn(m) : personDn(m))),
    memberOf: memberOf(cn),
  });
}
add(SERVICE_DN, {
  objectClass: ["top", "person", "user"],
  objectCategory: ["person"],
  cn: ["svc-ithub"],
  sAMAccountName: ["svc-ithub"],
  userPrincipalName: ["svc-ithub@ithub.test"],
  userAccountControl: ["512"],
  objectGUID: [guidOf("svc")],
});

const passwords = new Map([[SERVICE_DN.toLowerCase(), SERVICE_PASSWORD]]);
for (const p of people) passwords.set(personDn(p.name).toLowerCase(), PASSWORD);

// ── Filters, evaluated without case (AD's string matching), objectGUID byte for byte
const unescape = (v) =>
  Buffer.from(
    v.replace(/\\([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))),
    "latin1",
  );
function values(attrs, name) {
  const key = Object.keys(attrs).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? attrs[key] : [];
}
function matches(f, attrs) {
  switch (f.type) {
    case "AndFilter":
      return f.filters.every((x) => matches(x, attrs));
    case "OrFilter":
      return f.filters.some((x) => matches(x, attrs));
    case "NotFilter":
      return !matches(f.filter, attrs);
    case "PresenceFilter":
      return values(attrs, f.attribute).length > 0;
    case "EqualityFilter": {
      const want = unescape(String(f.value));
      return values(attrs, f.attribute).some((v) =>
        Buffer.isBuffer(v) ? v.equals(want) : String(v).toLowerCase() === want.toString("utf8").toLowerCase(),
      );
    }
    case "SubstringFilter": {
      const esc = (x) => x.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(
        `^${esc(f.initial ?? "")}.*${(f.any ?? []).map(esc).join(".*")}.*${esc(f.final ?? "")}$`,
        "s",
      );
      return values(attrs, f.attribute).some((v) => !Buffer.isBuffer(v) && re.test(String(v).toLowerCase()));
    }
    default:
      return false;
  }
}

// ── The LDAPS server, and the plain one (the same directory)
const server = ldap.createServer({
  certificate: readFileSync(join(dir, "dc.pem"), "utf8"),
  key: readFileSync(join(dir, "dc.key"), "utf8"),
});
const plainServer = ldap.createServer();

function bindHandler(req, res, next) {
  const name = req.dn.toString();
  const password = req.credentials ?? "";
  // AD also accepts user@domain as the bind name.
  const byUpn = [...entries.values()].find(
    (e) => values(e.attributes, "userPrincipalName")[0]?.toLowerCase() === name.toLowerCase(),
  );
  const dn = (byUpn?.dn ?? name).toLowerCase().replace(/,\s+/g, ",");
  const entry = entries.get(dn);
  if (!password || !entry || passwords.get(dn) !== password) return next(new ldap.InvalidCredentialsError());
  if (Number(values(entry.attributes, "userAccountControl")[0] ?? 0) & 2)
    return next(new ldap.InvalidCredentialsError());
  res.end();
  return next();
}

function searchHandler(req, res, next) {
  const bound = req.connection.ldap.bindDN?.toString() ?? "";
  if (!bound || bound === "cn=anonymous") return next(new ldap.OperationsError("Search needs a bind"));
  const base = req.dn.toString().toLowerCase().replace(/,\s+/g, ",");
  const wanted = (req.attributes ?? []).map((a) => a.toLowerCase());
  // ldapjs would drop attributes whose requested name isn't lower-case; we select them ourselves.
  res.attributes = ["*"];
  for (const e of entries.values()) {
    const dn = e.dn.toLowerCase();
    const inScope =
      req.scope === "base"
        ? dn === base
        : req.scope === "one"
          ? dn.split(",").slice(1).join(",") === base
          : dn === base || dn.endsWith(`,${base}`);
    if (!inScope || !matches(req.filter, e.attributes)) continue;
    const attributes = {};
    for (const [k, v] of Object.entries(e.attributes)) {
      if (wanted.length && !wanted.includes("*") && !wanted.includes(k.toLowerCase())) continue;
      attributes[k] = v;
    }
    res.send({ dn: e.dn, attributes });
  }
  res.end();
  return next();
}

server.bind(BASE, bindHandler);
server.search(BASE, searchHandler);
plainServer.bind(BASE, (req, res, next) =>
  PLAIN_SIGNING ? next(new ldap.StrongAuthRequiredError("Signing required")) : bindHandler(req, res, next),
);
plainServer.search(BASE, searchHandler);

server.listen(PORT, LISTEN, () => console.log(`AD stand-in on ldaps://localhost:${PORT} (base ${BASE})`));
plainServer.listen(PLAIN_PORT, LISTEN, () =>
  console.log(
    `AD stand-in on ldap://localhost:${PLAIN_PORT} (plain, testing only${PLAIN_SIGNING ? "; signing required" : ""})`,
  ),
);

// ── HTTP: health and the CA certificate
createHttpServer((req, res) => {
  if (req.url === "/healthz") return res.end(JSON.stringify({ ok: true }));
  if (req.url === "/ca.pem") {
    res.writeHead(200, { "content-type": "application/x-pem-file" });
    return res.end(CA);
  }
  res.writeHead(404);
  res.end();
}).listen(HTTP_PORT, () => console.log(`AD stand-in control on http://localhost:${HTTP_PORT}`));
