import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { breakGlassPolicy } from "@/server/breakglass-policy";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { ForbiddenError } from "@/server/errors";
import { claimInstall, installClaimable } from "./first-run";

const saved = { ...process.env };
const claim = (username: string, ip = "10.10.20.15") =>
  claimInstall({ username, password: "a-long-enough-password", confirm: "a-long-enough-password" }, ip);

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  for (const k of ["BREAKGLASS_ENABLED", "BREAKGLASS_ALLOWED_CIDRS"]) delete process.env[k];
  resetConfigForTests();
});

afterEach(() => {
  process.env = { ...saved };
  resetConfigForTests();
});

describe("first visit: creating the admin account", () => {
  it("is open on a new install and creates the break-glass admin, reachable from the visitor's address", async () => {
    expect(await installClaimable()).toBe(true);
    expect((await breakGlassPolicy()).enabled).toBe(false); // no account yet

    const r = await claim("admin");
    expect(r.username).toBe("admin");
    expect(r.totpUri).toMatch(/^otpauth:\/\/totp\//);
    expect(r.qrSvg).toMatch(/^<svg/);
    expect(r.backupCodes.length).toBeGreaterThan(5);
    expect(r.allowedFrom).toBe("10.10.20.15/32");

    const user = await db.user.findUniqueOrThrow({ where: { username: "admin" } });
    expect(user).toMatchObject({ kind: "BREAK_GLASS", roles: ["ADMIN"], isActive: true, twoFactorEnabled: true });
    expect(await breakGlassPolicy()).toEqual({ enabled: true, allowed: ["10.10.20.15/32"], source: "app" });
    expect(await db.auditEvent.count({ where: { action: "setup.claim", entityId: user.id } })).toBe(1);
  });

  it("stays open until the account is used, and a second visitor's attempt replaces an unused one", async () => {
    await claim("first");
    expect(await installClaimable()).toBe(true); // nobody has signed in yet
    await claim("second", "10.10.20.99");
    expect((await db.user.findUniqueOrThrow({ where: { username: "first" } })).isActive).toBe(false);
    expect((await breakGlassPolicy()).allowed).toEqual(["10.10.20.99/32"]);

    await db.user.update({ where: { username: "second" }, data: { lastLoginAt: new Date() } });
    expect(await installClaimable()).toBe(false);
    await expect(claim("third")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("is closed on installs where an admin has signed in, and on seeded ones", async () => {
    await db.user.create({
      data: { name: "Ada", email: "ada@example.test", kind: "ENTRA", roles: ["ADMIN"], lastLoginAt: new Date() },
    });
    expect(await installClaimable()).toBe(false);

    await resetDb();
    await db.systemState.create({ data: { key: "install.owner", value: { seeded: true } } });
    expect(await installClaimable()).toBe(false);
  });

  it("leaves .env overrides of the break-glass policy in charge", async () => {
    await claim("admin");
    process.env.BREAKGLASS_ALLOWED_CIDRS = "192.168.1.0/24";
    process.env.BREAKGLASS_ENABLED = "false";
    resetConfigForTests();
    expect(await breakGlassPolicy()).toEqual({ enabled: false, allowed: ["192.168.1.0/24"], source: "server" });
  });
});
