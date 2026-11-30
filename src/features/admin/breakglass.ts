import "server-only";
import { randomBytes } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { createScriptAuth } from "@/server/auth";
import { db } from "@/server/db";
import { mutate } from "@/server/mutate";

export interface BreakGlassCredentials {
  userId: string;
  username: string;
  password: string;
  totpURI: string;
  totpSecret: string;
  backupCodes: string[];
}

/** A 24-character password from an unambiguous alphabet. */
export function generatePassword(length = 24): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%^*-_=+";
  const bytes = randomBytes(length);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

/** Turns Set-Cookie response headers into a Cookie request header. */
function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

/**
 * Creates (or fully rotates) the break-glass admin: password + TOTP, ADMIN role.
 * Returns the credentials ONCE; nothing secret is stored in plain text.
 */
export async function provisionBreakGlass(
  username: string,
  opts: { password?: string } = {},
): Promise<BreakGlassCredentials> {
  const name = username.trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,64}$/.test(name)) throw new Error("Username: 3-64 characters, a-z 0-9 . _ -");
  const password = opts.password ?? generatePassword();
  const hash = await hashPassword(password);

  const userId = await mutate(systemActor(), async (tx) => {
    const existing = await tx.user.findUnique({ where: { username: name } });
    if (existing && existing.kind !== "BREAK_GLASS") throw new Error(`"${name}" belongs to a non-break-glass user.`);
    const user =
      existing ??
      (await tx.user.create({
        data: {
          name: "Break-glass admin",
          email: `${name}@breakglass.invalid`,
          emailVerified: true,
          username: name,
          displayUsername: name,
          kind: "BREAK_GLASS",
          roles: ["ADMIN"],
        },
      }));
    await tx.user.update({
      where: { id: user.id },
      data: { isActive: true, twoFactorEnabled: false, roles: ["ADMIN"] },
    });
    await tx.twoFactor.deleteMany({ where: { userId: user.id } });
    await tx.session.deleteMany({ where: { userId: user.id } });
    await tx.account.deleteMany({ where: { userId: user.id, providerId: "credential" } });
    await tx.account.create({
      data: { userId: user.id, providerId: "credential", accountId: user.id, password: hash },
    });
    await audit(tx, {
      action: existing ? "auth.breakglass.rotate" : "auth.breakglass.create",
      entityType: "user",
      entityId: user.id,
      summary: `Break-glass account ${name} ${existing ? "rotated" : "created"}`,
    });
    return user.id;
  });

  // Enable TOTP through Better Auth so the secret is stored in its own encrypted format.
  const auth = createScriptAuth();
  const signIn = await auth.api.signInUsername({ body: { username: name, password }, returnHeaders: true });
  const headers = new Headers({ cookie: cookieHeader(signIn.headers) });
  const enabled = await auth.api.enableTwoFactor({ body: { password }, headers });
  if (enabled.method !== "totp") throw new Error("Expected TOTP enrolment");
  await auth.api.signOut({ headers });
  await db.session.deleteMany({ where: { userId } });

  const secret = new URL(enabled.totpURI).searchParams.get("secret") ?? "";
  return {
    userId,
    username: name,
    password,
    totpURI: enabled.totpURI,
    totpSecret: secret,
    backupCodes: enabled.backupCodes,
  };
}

export async function disableBreakGlass(username: string): Promise<void> {
  const name = username.trim().toLowerCase();
  await mutate(systemActor(), async (tx) => {
    const user = await tx.user.findUnique({ where: { username: name } });
    if (!user || user.kind !== "BREAK_GLASS") throw new Error(`No break-glass account "${name}".`);
    await tx.user.update({ where: { id: user.id }, data: { isActive: false } });
    await tx.session.deleteMany({ where: { userId: user.id } });
    await audit(tx, { action: "auth.breakglass.disable", entityType: "user", entityId: user.id });
  });
}
