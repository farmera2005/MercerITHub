import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import { systemActor, principalKeysFor, type Actor } from "@/server/actor";
import { db } from "@/server/db";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, setSetting, writeSetting } from "@/server/settings";
import { setStoredSecret } from "@/server/stored-secrets";
import { checkPassword, completeSecondFactor, MAX_FAILURES, resetAuthenticator, startPending } from "./sign-in";
import { stepOf, totpAt } from "./totp";

/** Signing in with an AD account (decision 34), against the AD stand-in (docker/dev/ad). */
const PORT = 4676;
const HTTP = 4677;
const PASSWORD = "ithub-test-password";
let proc: ChildProcess;
let ca = "";

beforeAll(async () => {
  // Stored secrets and authenticators are encrypted with the app key (a test one here).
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

async function configureAd(enabled = true) {
  clearSettingsCache();
  await mutate(systemActor(), async (tx) => {
    const a = systemActor();
    await writeSetting(tx, a, "ad.urls", [`ldaps://localhost:${PORT}`]);
    await writeSetting(tx, a, "ad.baseDn", "DC=ithub,DC=test");
    await writeSetting(tx, a, "ad.bindDn", "CN=svc-ithub,OU=Service Accounts,DC=ithub,DC=test");
    await writeSetting(tx, a, "ad.caCertificate", ca);
    await writeSetting(tx, a, "ad.roleGroups", {
      AGENT: ["CN=IT Staff,OU=Groups,DC=ithub,DC=test"],
      KNOWLEDGE_MANAGER: ["CN=IT Knowledge,OU=Groups,DC=ithub,DC=test"],
      APPROVER: ["CN=Managers,OU=Groups,DC=ithub,DC=test"],
      ADMIN: ["CN=IT Admins,OU=Groups,DC=ithub,DC=test"],
    });
    await writeSetting(tx, a, "ad.enabled", enabled);
    await setStoredSecret(tx, a, "ad_bind_password", "svc-password");
  });
}

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  await configureAd();
});

describe("signing in with an AD account", () => {
  it("a requester signs in with the network password; IT Hub creates them from AD", async () => {
    const r = await checkPassword("requester", PASSWORD, { ip: "10.0.0.5" });
    expect(r.kind).toBe("signed_in");
    const u = await db.user.findUniqueOrThrow({ where: { id: r.userId } });
    expect(u).toMatchObject({
      email: "requester@ithub.test",
      name: "Riley Requester",
      kind: "ENTRA",
      roles: [],
      officeLocation: "Celina",
      isActive: true,
    });
    expect(u.adObjectGuid).toMatch(/^[0-9a-f-]{36}$/);
    expect(u.lastLoginAt).not.toBeNull();
    expect(await db.auditEvent.count({ where: { action: "auth.login", entityId: u.id } })).toBe(1);
    // Signing in again is the same person.
    expect((await checkPassword("requester@ithub.test", PASSWORD)).userId).toBe(u.id);
  });

  it("links to the person who already signs in with Microsoft (same email)", async () => {
    const existing = await db.user.create({
      data: {
        email: "approver@ithub.test",
        name: "Avery (Microsoft)",
        kind: "ENTRA",
        entraObjectId: "a0000000-0000-4000-8000-000000000005",
      },
    });
    const r = await checkPassword("approver", PASSWORD);
    expect(r).toMatchObject({ kind: "signed_in", userId: existing.id });
    expect(await db.user.findUniqueOrThrow({ where: { id: existing.id } })).toMatchObject({
      roles: ["APPROVER"],
      name: "Avery Approver",
    });
  });

  it("refuses a wrong password, an unknown or disabled account, with one message; then throttles", async () => {
    await expect(checkPassword("requester", "wrong")).rejects.toMatchObject({ code: "invalid" });
    await expect(checkPassword("nobody", PASSWORD)).rejects.toMatchObject({ code: "invalid" });
    await expect(checkPassword("former", PASSWORD)).rejects.toMatchObject({ code: "invalid" });
    await expect(checkPassword("requester", "")).rejects.toMatchObject({ code: "invalid" });
    expect(await db.user.count({ where: { email: "former@ithub.test" } })).toBe(0);
    for (let i = 0; i < MAX_FAILURES; i++) await checkPassword("agent", "wrong").catch(() => undefined);
    // Five failures for "agent": even the right password waits now.
    await expect(checkPassword("agent", PASSWORD)).rejects.toMatchObject({ code: "throttled" });
    // Wrong password, unknown, disabled, and the five for "agent" (an empty password never reaches AD).
    expect(await db.auditEvent.count({ where: { action: "auth.ldap.password_failed" } })).toBe(3 + MAX_FAILURES);
  });

  it("is unavailable while AD sign-in is off, or when AD can't be reached", async () => {
    await configureAd(false);
    await expect(checkPassword("requester", PASSWORD)).rejects.toMatchObject({ code: "unavailable" });
    await configureAd(true);
    await setSetting(systemActor(), "ad.urls", ["ldaps://localhost:1"]);
    await expect(checkPassword("requester", PASSWORD)).rejects.toMatchObject({ code: "unavailable" });
  });
});

describe("IT staff need IT Hub's authenticator (decision 34b)", () => {
  it("an agent sets one up at the first sign-in, then gives a code each time", async () => {
    const first = await checkPassword("agent", PASSWORD);
    expect(first).toMatchObject({ kind: "enroll", email: "agent@ithub.test" });
    if (first.kind !== "enroll") throw new Error();
    const u = await db.user.findUniqueOrThrow({ where: { id: first.userId } });
    expect(u.roles).toEqual(["AGENT"]);
    expect(u.lastLoginAt).toBeNull(); // not signed in yet
    const id = await startPending(first);
    const t0 = new Date();
    await expect(completeSecondFactor(id, "000000", { now: t0 })).rejects.toMatchObject({ code: "bad_code" });
    const done = await completeSecondFactor(id, totpAt(first.secret, stepOf(t0)), { now: t0 });
    expect(done).toEqual({ userId: u.id, enrolled: true });
    expect(await db.authenticator.count({ where: { userId: u.id } })).toBe(1);

    // Next time: a code from the same authenticator, and the same code can't be used twice.
    const again = await checkPassword("agent", PASSWORD);
    expect(again.kind).toBe("totp");
    if (again.kind !== "totp") throw new Error();
    const t1 = new Date(t0.getTime() + 60_000);
    const pending = await startPending(again);
    await expect(completeSecondFactor(pending, totpAt(first.secret, stepOf(t0)), { now: t1 })).rejects.toMatchObject({
      code: "bad_code",
    });
    expect(await completeSecondFactor(pending, totpAt(first.secret, stepOf(t1)), { now: t1 })).toEqual({
      userId: u.id,
      enrolled: false,
    });
  });

  it("nested groups count: Morgan is an agent through Help Desk Tier 2", async () => {
    const r = await checkPassword("multi", PASSWORD);
    expect(r.kind).toBe("enroll");
    expect((await db.user.findUniqueOrThrow({ where: { id: r.userId } })).roles).toEqual([
      "AGENT",
      "KNOWLEDGE_MANAGER",
    ]);
  });

  it("five wrong codes end the attempt; a stale step can't be used", async () => {
    const r = await checkPassword("admin", PASSWORD);
    if (r.kind !== "enroll") throw new Error(r.kind);
    const id = await startPending(r);
    for (let i = 1; i < 5; i++)
      await expect(completeSecondFactor(id, "000000")).rejects.toMatchObject({ code: "bad_code" });
    await expect(completeSecondFactor(id, "000000")).rejects.toMatchObject({ code: "expired" });
    await expect(completeSecondFactor(id, totpAt(r.secret, stepOf(new Date())))).rejects.toMatchObject({
      code: "expired",
    });
    const late = await startPending(r, new Date(Date.now() - 6 * 60_000));
    await expect(completeSecondFactor(late, totpAt(r.secret, stepOf(new Date())))).rejects.toMatchObject({
      code: "expired",
    });
  });

  it("an Admin resets a lost authenticator; the person sets up a new one", async () => {
    const r = await checkPassword("agent", PASSWORD);
    if (r.kind !== "enroll") throw new Error();
    await completeSecondFactor(await startPending(r), totpAt(r.secret, stepOf(new Date())));
    const ada = await db.user.create({ data: { email: "boss@ithub.test", name: "Boss", roles: ["ADMIN"] } });
    const admin: Actor = {
      kind: "user",
      userId: ada.id,
      displayName: "Boss",
      roles: ["REQUESTER", "ADMIN"],
      groupIds: [],
      principalKeys: principalKeysFor(["REQUESTER", "ADMIN"], []),
    };
    const agent: Actor = {
      ...admin,
      userId: r.userId,
      roles: ["REQUESTER", "AGENT"],
      principalKeys: principalKeysFor(["REQUESTER", "AGENT"], []),
    };
    await expect(resetAuthenticator(agent, r.userId)).rejects.toThrow();
    await resetAuthenticator(admin, r.userId);
    expect(await db.authenticator.count()).toBe(0);
    expect((await checkPassword("agent", PASSWORD)).kind).toBe("enroll");
    expect(await db.auditEvent.count({ where: { action: "auth.authenticator.reset" } })).toBe(1);
  });
});
