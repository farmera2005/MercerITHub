import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import { registerAdGroup } from "@/features/admin/groups";
import { principalKeysFor, type Actor } from "@/server/actor";
import { db } from "@/server/db";
import { clearSettingsCache } from "@/server/settings";
import { adHealth, checkAd, getAdSetup, saveAdConnection, saveRoleGroups, searchAdGroups, setAdEnabled } from "./setup";
import { syncAdDirectory } from "./sync";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

/** Admin → Active Directory and the nightly AD sync (decision 34), against the AD stand-in. */
const PORT = 4666;
const HTTP = 4667;
const PLAIN = 4668; // the stand-in's plain LDAP listener (AD_PORT + 2)
let proc: ChildProcess;
let ca = "";
let admin: Actor;

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  proc = spawn(process.execPath, ["docker/dev/ad/server.mjs"], {
    env: { ...process.env, AD_PORT: String(PORT), AD_HTTP_PORT: String(HTTP) },
    stdio: "ignore",
  });
  for (let i = 0; i < 100 && !ca; i++) {
    ca = await fetch(`http://localhost:${HTTP}/ca.pem`).then(
      (r) => (r.ok ? r.text() : ""),
      () => "",
    );
    if (!ca) await new Promise((r) => setTimeout(r, 100));
  }
}, 30_000);
afterAll(() => proc?.kill());

const G = (cn: string) => `CN=${cn},OU=Groups,DC=ithub,DC=test`;

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  const u = await db.user.create({ data: { email: "boss@ithub.test", name: "Boss", roles: ["ADMIN"] } });
  admin = {
    kind: "user",
    userId: u.id,
    displayName: "Boss",
    roles: ["REQUESTER", "ADMIN"],
    groupIds: [],
    principalKeys: principalKeysFor(["REQUESTER", "ADMIN"], []),
  };
  await db.site.create({ data: { name: "Celina" } });
});

const connect = () =>
  saveAdConnection(admin, {
    urls: [`ldaps://localhost:${PORT}`],
    baseDn: "DC=ithub,DC=test",
    bindDn: "CN=svc-ithub,OU=Service Accounts,DC=ithub,DC=test",
    bindPassword: "svc-password",
    caCertificate: ca,
  });

describe("Admin → Active Directory", () => {
  it("saves the connection (password encrypted, never shown), checks it, maps roles, then turns on", async () => {
    await connect();
    const view = await getAdSetup();
    expect(view).toMatchObject({ configured: true, active: false, bindPasswordSet: true });
    expect(view.ca).toMatchObject({ ok: true, certs: [{ subject: expect.stringContaining("IT Hub test root CA") }] });
    expect(JSON.stringify(view)).not.toContain("svc-password");
    expect(JSON.stringify(await db.storedSecret.findMany())).not.toContain("svc-password");

    // No Admin group yet: the check says so, and AD can't be turned on.
    let checks = await checkAd();
    expect(checks.find((c) => c.label.startsWith("Connected to"))?.status).toBe("ok");
    expect(checks.find((c) => c.label.startsWith("Can read the directory"))?.label).toMatch(/\d+ people/);
    expect(checks.find((c) => c.label.includes("Admin role"))?.status).toBe("fail");
    await expect(setAdEnabled(admin, { enabled: true })).rejects.toThrow(/Admin role/);

    expect((await searchAdGroups("admins")).map((g) => g.name)).toEqual(["IT Admins"]);
    await saveRoleGroups(admin, {
      ADMIN: [G("IT Admins")],
      AGENT: [G("IT Staff")],
      KNOWLEDGE_MANAGER: [G("IT Knowledge")],
      APPROVER: [G("Managers")],
    });
    checks = await checkAd();
    expect(checks.filter((c) => c.status === "fail")).toEqual([]);
    await setAdEnabled(admin, { enabled: true });
    expect((await getAdSetup()).active).toBe(true);
  });

  it("refuses a CA that isn't a certificate, and an unreachable or untrusted DC fails the check", async () => {
    await expect(
      saveAdConnection(admin, {
        urls: [`ldaps://localhost:${PORT}`],
        baseDn: "DC=ithub,DC=test",
        bindDn: "CN=svc-ithub,OU=Service Accounts,DC=ithub,DC=test",
        caCertificate: "not a cert",
      }),
    ).rejects.toThrow(/PEM/);
    await saveAdConnection(admin, {
      urls: [`ldaps://localhost:${PORT}`],
      baseDn: "DC=ithub,DC=test",
      bindDn: "CN=svc-ithub,OU=Service Accounts,DC=ithub,DC=test",
      bindPassword: "svc-password",
      caCertificate: "",
    });
    const [only] = (await checkAd()).filter((c) => c.status === "fail");
    expect(only?.detail).toMatch(/certificate isn't trusted/);
  });

  it("allows plain LDAP for testing once confirmed, audits it, and keeps warning about it", async () => {
    const plain = {
      urls: [`ldap://localhost:${PLAIN}`],
      baseDn: "DC=ithub,DC=test",
      bindDn: "CN=svc-ithub,OU=Service Accounts,DC=ithub,DC=test",
      bindPassword: "svc-password",
    };
    await expect(saveAdConnection(admin, plain)).rejects.toThrow(/Tick the box/);
    await saveAdConnection(admin, { ...plain, plainLdapAcknowledged: true });
    expect(await getAdSetup()).toMatchObject({ plainLdap: true, configured: true });
    expect(await db.auditEvent.count({ where: { action: "ad.plain_ldap.on" } })).toBe(1);

    await saveRoleGroups(admin, { ADMIN: [G("IT Admins")], AGENT: [], KNOWLEDGE_MANAGER: [], APPROVER: [] });
    const checks = await checkAd();
    expect(checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(checks.find((c) => c.status === "warn")?.label).toMatch(/Plain LDAP: passwords cross the network/);
    expect(checks.some((c) => c.label.includes("over plain LDAP as the service account"))).toBe(true);
    await setAdEnabled(admin, { enabled: true });
    expect(await adHealth()).toMatchObject({ status: "degraded", detail: expect.stringMatching(/plain LDAP/) });

    // Back to LDAPS: audited, and health is ok again.
    await connect();
    expect(await db.auditEvent.count({ where: { action: "ad.plain_ldap.off" } })).toBe(1);
    expect(await adHealth()).toMatchObject({ status: "ok" });
  });
});

describe("the nightly AD sync", () => {
  beforeEach(async () => {
    await connect();
    await saveRoleGroups(admin, {
      ADMIN: [G("IT Admins")],
      AGENT: [G("IT Staff")],
      KNOWLEDGE_MANAGER: [],
      APPROVER: [G("Managers")],
    });
    await setAdEnabled(admin, { enabled: true });
  });

  it("brings in people, roles, offices, managers; registered groups get their nested members", async () => {
    const sec = await registerAdGroup(admin, {
      adObjectGuid: (await searchAdGroups("IT Staff"))[0]!.guid,
      isAssignmentGroup: true,
    });
    const r = await syncAdDirectory();
    if ("skipped" in r) throw new Error("skipped");
    expect(r.people.seen).toBeGreaterThanOrEqual(9);
    const by = async (email: string) => db.user.findUniqueOrThrow({ where: { email }, include: { site: true } });
    const riley = await by("requester@ithub.test");
    const avery = await by("approver@ithub.test");
    expect(riley).toMatchObject({ roles: [], managerId: avery.id, isActive: true });
    expect(riley.site?.name).toBe("Celina");
    expect((await by("multi@ithub.test")).roles).toEqual(["AGENT"]); // through Help Desk Tier 2
    expect((await by("admin@ithub.test")).roles).toEqual(["ADMIN"]);
    expect((await by("former@ithub.test")).isActive).toBe(false); // disabled in AD
    // IT Staff's members, the nested ones too (Morgan via Tier 2); not disabled accounts.
    const members = await db.groupMember.findMany({ where: { groupId: sec.id }, include: { user: true } });
    expect(members.map((m) => m.user.email).sort()).toEqual([
      "agent@ithub.test",
      "multi@ithub.test",
      "secagent@ithub.test",
    ]);
    expect(members.every((m) => m.source === "AD")).toBe(true);
  });

  it("deactivates people who left AD and ends their sessions; a second run changes nothing", async () => {
    await syncAdDirectory();
    const ghost = await db.user.create({
      data: { email: "left@ithub.test", name: "Left", adObjectGuid: "11111111-2222-4333-8444-555555555555" },
    });
    await db.session.create({
      data: { userId: ghost.id, token: "t-left", expiresAt: new Date(Date.now() + 3600_000) },
    });
    const r = await syncAdDirectory();
    if ("skipped" in r) throw new Error("skipped");
    expect(r.people.deactivated).toBe(1);
    expect((await db.user.findUniqueOrThrow({ where: { id: ghost.id } })).isActive).toBe(false);
    expect(await db.session.count({ where: { userId: ghost.id } })).toBe(0);
    expect((await syncAdDirectory()) as { managersLinked: number }).toMatchObject({ managersLinked: 0 });
  });

  it("does nothing while AD sign-in is off", async () => {
    await setAdEnabled(admin, { enabled: false });
    expect(await syncAdDirectory()).toEqual({ skipped: true });
  });
});
