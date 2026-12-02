import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdError, withAd } from "./client";
import { normalizeDn, rolesFromGroups } from "./ldap-utils";
import type { AdSettings } from "./settings";

/** The AD client against the AD stand-in (docker/dev/ad), over LDAPS with its throwaway CA. */
const PORT = 4686;
const HTTP = 4687;
let proc: ChildProcess;
let s: AdSettings;

beforeAll(async () => {
  proc = spawn(process.execPath, ["docker/dev/ad/server.mjs"], {
    env: { ...process.env, AD_PORT: String(PORT), AD_HTTP_PORT: String(HTTP) },
    stdio: "ignore",
  });
  let ca = "";
  for (let i = 0; i < 100 && !ca; i++) {
    ca = await fetch(`http://localhost:${HTTP}/ca.pem`).then(
      (r) => (r.ok ? r.text() : ""),
      () => "",
    );
    if (!ca) await new Promise((r) => setTimeout(r, 100));
  }
  s = {
    enabled: true,
    urls: [`ldaps://localhost:${PORT}`],
    baseDn: "DC=ithub,DC=test",
    bindDn: "CN=svc-ithub,OU=Service Accounts,DC=ithub,DC=test",
    bindPassword: "svc-password",
    bindPasswordSource: "app",
    caCertificate: ca,
    roleGroups: {
      AGENT: ["CN=IT Staff,OU=Groups,DC=ithub,DC=test"],
      KNOWLEDGE_MANAGER: ["CN=IT Knowledge,OU=Groups,DC=ithub,DC=test"],
      APPROVER: ["CN=Managers,OU=Groups,DC=ithub,DC=test"],
      ADMIN: ["CN=IT Admins,OU=Groups,DC=ithub,DC=test"],
    },
  };
}, 30_000);
afterAll(() => proc?.kill());

describe("the AD client", () => {
  it("finds people however they type their account, and nothing for odd input", async () => {
    await withAd(s, async (ad) => {
      for (const login of ["agent", "AGENT", "agent@ithub.test", "ITHUB\\agent"]) {
        expect((await ad.findPerson(login))?.name, login).toBe("Alex Agent");
      }
      const alex = (await ad.findPerson("agent"))!;
      expect(alex).toMatchObject({
        username: "agent",
        email: "agent@ithub.test",
        upn: "agent@ithub.test",
        title: "IT Support Specialist",
        office: "Celina",
        enabled: true,
      });
      expect(alex.guid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect((await ad.findPersonByGuid(alex.guid))?.dn).toBe(alex.dn);
      expect(await ad.findPerson("nobody")).toBeNull();
      expect(await ad.findPerson("*")).toBeNull(); // escaped, not a wildcard
      expect(await ad.findPerson("")).toBeNull();
      expect((await ad.findPerson("requester"))?.managerDn).toBe("CN=Avery Approver,OU=People,DC=ithub,DC=test");
      expect((await ad.findPerson("former"))?.enabled).toBe(false);
    });
  });

  it("checks passwords by binding as the person; never an empty one", async () => {
    await withAd(s, async (ad) => {
      const alex = (await ad.findPerson("agent"))!;
      expect(await ad.verifyPassword(alex, "ithub-test-password")).toBe(true);
      expect(await ad.verifyPassword(alex, "wrong")).toBe(false);
      expect(await ad.verifyPassword(alex, "")).toBe(false);
    });
  });

  it("follows nested groups, so a group inside a mapped group gives its role", async () => {
    await withAd(s, async (ad) => {
      const morgan = (await ad.findPerson("multi"))!;
      const groups = await ad.groupsOf(morgan);
      expect(groups).toContain(normalizeDn("CN=Help Desk Tier 2,OU=Groups,DC=ithub,DC=test"));
      expect(groups).toContain(normalizeDn("CN=IT Staff,OU=Groups,DC=ithub,DC=test")); // through Tier 2
      expect(rolesFromGroups(groups, s.roleGroups)).toEqual(["AGENT", "KNOWLEDGE_MANAGER"]);
      const riley = (await ad.findPerson("requester"))!;
      expect(rolesFromGroups(await ad.groupsOf(riley), s.roleGroups)).toEqual([]);
    });
  });

  it("lists everyone, and finds groups by name and objectGUID", async () => {
    await withAd(s, async (ad) => {
      const people = await ad.listPeople();
      expect(people.map((p) => p.username)).toEqual(expect.arrayContaining(["agent", "requester", "former", "nina"]));
      const [staff] = await ad.searchGroups("staff");
      expect(staff).toMatchObject({ name: "IT Staff", dn: "CN=IT Staff,OU=Groups,DC=ithub,DC=test" });
      expect((await ad.getGroup(staff!.guid))?.name).toBe("IT Staff");
      expect((await ad.getGroupByDn(staff!.dn))?.guid).toBe(staff!.guid);
      expect(await ad.searchGroups("*")).toEqual([]);
    });
  });

  it("fails over to the next domain controller, and says why it can't connect", async () => {
    // The first DC is down; the second answers.
    expect(await withAd({ ...s, urls: ["ldaps://localhost:1", s.urls[0]!] }, async (ad) => ad.url)).toBe(s.urls[0]);
    await expect(withAd({ ...s, caCertificate: "" }, async () => 0)).rejects.toMatchObject({ code: "tls" });
    await expect(withAd({ ...s, bindPassword: "nope" }, async () => 0)).rejects.toMatchObject({ code: "service_bind" });
    await expect(withAd({ ...s, urls: ["ldaps://localhost:1"] }, async () => 0)).rejects.toBeInstanceOf(AdError);
  });
});
