import "server-only";
import { randomBytes } from "node:crypto";
import type { Role } from "@/generated/prisma/enums";
import { systemActor, type Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { decrypt, encrypt } from "@/server/crypto";
import { db, type Tx } from "@/server/db";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { logger } from "@/server/logger";
import { mutate, unchanged } from "@/server/mutate";
import { buildSiteMatcher } from "../entra/sync";
import { AdError, withAd, type AdPerson } from "./client";
import { needsSecondFactor, normalizeLogin, rolesFromGroups } from "./ldap-utils";
import { adActive, loadAdSettings } from "./settings";
import { newTotpSecret, verifyTotp } from "./totp";

/**
 * Signing in with an AD account (decision 34). The password is checked against AD; IT Hub never
 * stores it. People with the Agent, Knowledge Manager or Admin role then give a code from IT
 * Hub's own authenticator (set up at their first sign-in); nobody gets a session before that.
 */

export class LdapSignInError extends Error {
  constructor(
    message: string,
    readonly code: "invalid" | "throttled" | "unavailable" | "no_email" | "expired" | "bad_code",
  ) {
    super(message);
  }
}

const INVALID = "That account name or password isn't right.";
/** Failed passwords per account name before IT Hub stops asking AD for a while (protects AD's own lockout). */
export const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60_000;
const PENDING_MS = 5 * 60_000;
const MAX_CODE_ATTEMPTS = 5;

// ─────────────────────────────────────────────── People from AD

export const emailOfAd = (p: Pick<AdPerson, "email" | "upn">) => {
  const e = (p.email ?? p.upn ?? "").trim().toLowerCase();
  return e.includes("@") ? e : null;
};

/**
 * Creates or updates the IT Hub person for someone in AD (sign-in and the nightly sync): matched
 * by objectGUID, else by email or UPN (the same person who signs in with Microsoft). Returns
 * null when the AD account has no email or UPN.
 */
export async function upsertFromAd(
  tx: Tx,
  p: AdPerson,
  roles: Role[],
  opts: { siteOf?: (office: string | null) => string | null; now?: Date } = {},
): Promise<{ id: string; created: boolean; rolesBefore: Role[] } | null> {
  const email = emailOfAd(p);
  if (!email) return null;
  const emails = [...new Set([email, p.upn, p.email].filter((x): x is string => !!x))];
  const existing =
    (await tx.user.findUnique({ where: { adObjectGuid: p.guid } })) ??
    (await tx.user.findFirst({
      where: {
        kind: "ENTRA",
        adObjectGuid: null,
        OR: emails.map((e) => ({ email: { equals: e, mode: "insensitive" as const } })),
      },
    }));
  const data = {
    adObjectGuid: p.guid,
    email,
    name: p.name,
    jobTitle: p.title,
    department: p.department,
    officeLocation: p.office,
    phone: p.phone,
    roles,
    isActive: p.enabled,
    lastSyncedAt: opts.now ?? new Date(),
    ...(opts.siteOf ? { siteId: opts.siteOf(p.office) } : {}),
  };
  if (existing) {
    await tx.user.update({ where: { id: existing.id }, data });
    return { id: existing.id, created: false, rolesBefore: existing.roles };
  }
  const created = await tx.user.create({ data: { ...data, kind: "ENTRA", emailVerified: true } });
  return { id: created.id, created: true, rolesBefore: [] };
}

async function siteMatcher() {
  return buildSiteMatcher(await db.site.findMany({ where: { isActive: true } }));
}

// ─────────────────────────────────────────────── Throttling failed passwords

const failKey = (login: string) => `ldap-fail:${normalizeLogin(login)}`;

async function recentFailures(login: string, now: Date) {
  return db.verification.count({ where: { identifier: failKey(login), expiresAt: { gt: now } } });
}

async function recordFailure(login: string, ip: string | undefined, reason: string, now: Date) {
  await db.verification.create({
    data: { identifier: failKey(login), value: reason, expiresAt: new Date(now.getTime() + FAILURE_WINDOW_MS) },
  });
  logger.warn({ event: "auth.ldap.password_failed", login: normalizeLogin(login), ip, reason }, "LDAP sign-in failed");
  await mutate(systemActor(), (tx) =>
    audit(tx, {
      action: "auth.ldap.password_failed",
      entityType: "user",
      summary: `Network sign-in failed for ${normalizeLogin(login)} (${reason})`,
      after: { login: normalizeLogin(login), ip, reason },
    }),
  );
}

// ─────────────────────────────────────────────── The password step

export type PasswordResult =
  | { kind: "signed_in"; userId: string }
  | { kind: "totp"; userId: string }
  | { kind: "enroll"; userId: string; secret: string; email: string };

export async function checkPassword(
  login: string,
  password: string,
  ctx: { ip?: string; now?: Date } = {},
): Promise<PasswordResult> {
  const now = ctx.now ?? new Date();
  const s = await loadAdSettings();
  if (!adActive(s)) throw new LdapSignInError("Signing in with a network account isn't set up.", "unavailable");
  if (!normalizeLogin(login) || !password) throw new LdapSignInError(INVALID, "invalid");
  if ((await recentFailures(login, now)) >= MAX_FAILURES) {
    logger.warn({ event: "auth.ldap.throttled", login: normalizeLogin(login), ip: ctx.ip }, "LDAP sign-in throttled");
    throw new LdapSignInError("Too many failed attempts for this account. Wait 15 minutes and try again.", "throttled");
  }

  let found: { person: AdPerson; roles: Role[] } | null;
  try {
    found = await withAd(s, async (ad) => {
      const person = await ad.findPerson(login);
      if (!person || !person.enabled) return null;
      if (!(await ad.verifyPassword(person, password))) return null;
      return { person, roles: rolesFromGroups(await ad.groupsOf(person), s.roleGroups) };
    });
  } catch (err) {
    if (err instanceof AdError) {
      logger.error({ err, code: err.code }, "LDAP sign-in: Active Directory unavailable");
      throw new LdapSignInError(
        "IT Hub can't reach Active Directory right now. Try again shortly, or sign in with Microsoft.",
        "unavailable",
      );
    }
    throw err;
  }
  if (!found) {
    await recordFailure(login, ctx.ip, "invalid", now);
    throw new LdapSignInError(INVALID, "invalid");
  }
  const { person, roles } = found;
  const siteOf = await siteMatcher();
  const result = await mutate(systemActor(), async (tx) => {
    const u = await upsertFromAd(tx, person, roles, { siteOf, now });
    if (!u) return null;
    await audit(tx, {
      action: "auth.ldap.password_ok",
      entityType: "user",
      entityId: u.id,
      after: { roles, ip: ctx.ip },
    });
    if ([...u.rolesBefore].sort().join() !== [...roles].sort().join()) {
      await audit(tx, {
        action: "user.roles.change",
        entityType: "user",
        entityId: u.id,
        summary: "Roles changed in Active Directory",
        before: { roles: u.rolesBefore },
        after: { roles },
      });
    }
    return u;
  });
  if (!result) throw new LdapSignInError("Your AD account has no email address or UPN; ask IT to add one.", "no_email");
  await db.verification.deleteMany({ where: { identifier: failKey(login) } });

  if (!needsSecondFactor(roles)) {
    await finishSignIn(result.id, { method: "ldap", ip: ctx.ip, now });
    return { kind: "signed_in", userId: result.id };
  }
  const has = await db.authenticator.findUnique({ where: { userId: result.id } });
  if (has) return { kind: "totp", userId: result.id };
  return { kind: "enroll", userId: result.id, secret: newTotpSecret(), email: emailOfAd(person)! };
}

/** The sign-in is complete: last sign-in time and the audit event. */
export async function finishSignIn(userId: string, o: { method: string; ip?: string; now?: Date }) {
  await mutate(systemActor(), async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { lastLoginAt: o.now ?? new Date() } });
    await audit(tx, {
      action: "auth.login",
      entityType: "user",
      entityId: userId,
      after: { method: o.method, ip: o.ip },
    });
  });
}

// ─────────────────────────────────────────────── The pending second step

/**
 * Between the password and the code: a 5-minute row in the verification table, named by the
 * random id in a signed cookie. Enrollment keeps the new secret there (encrypted) until the
 * first good code.
 */
interface Pending {
  userId: string;
  step: "totp" | "enroll";
  secretEnc?: string;
  attempts: number;
}

export async function startPending(r: Exclude<PasswordResult, { kind: "signed_in" }>, now = new Date()) {
  const id = `ldap-2fa:${randomBytes(24).toString("base64url")}`;
  const value: Pending = {
    userId: r.userId,
    step: r.kind,
    attempts: 0,
    ...(r.kind === "enroll" ? { secretEnc: encrypt(r.secret) } : {}),
  };
  await db.verification.create({
    data: { identifier: id, value: JSON.stringify(value), expiresAt: new Date(now.getTime() + PENDING_MS) },
  });
  return id;
}

async function loadPending(id: string, now: Date) {
  const row = await db.verification.findFirst({ where: { identifier: id } });
  if (!row || row.expiresAt <= now || !id.startsWith("ldap-2fa:")) {
    throw new LdapSignInError("That took too long. Sign in again.", "expired");
  }
  return { row, pending: JSON.parse(row.value) as Pending };
}

/**
 * The code for a pending sign-in: the person's authenticator (or, when enrolling, the new one).
 * Returns the user id to start the session for. Five wrong codes end the attempt.
 */
export async function completeSecondFactor(
  id: string,
  code: string,
  ctx: { ip?: string; now?: Date } = {},
): Promise<{ userId: string; enrolled: boolean }> {
  const now = ctx.now ?? new Date();
  const { row, pending } = await loadPending(id, now);
  const secret =
    pending.step === "enroll"
      ? decrypt(pending.secretEnc!)
      : decrypt((await db.authenticator.findUniqueOrThrow({ where: { userId: pending.userId } })).secretEnc);
  const step = verifyTotp(secret, code, now);
  const last =
    pending.step === "totp"
      ? (await db.authenticator.findUnique({ where: { userId: pending.userId } }))?.lastUsedStep
      : null;
  if (step === null || (last !== null && last !== undefined && BigInt(step) <= last)) {
    const attempts = pending.attempts + 1;
    if (attempts >= MAX_CODE_ATTEMPTS) await db.verification.delete({ where: { id: row.id } });
    else
      await db.verification.update({
        where: { id: row.id },
        data: { value: JSON.stringify({ ...pending, attempts }) },
      });
    logger.warn({ event: "auth.ldap.totp_failed", userId: pending.userId, ip: ctx.ip }, "LDAP sign-in: wrong code");
    await mutate(systemActor(), (tx) =>
      audit(tx, {
        action: "auth.ldap.totp_failed",
        entityType: "user",
        entityId: pending.userId,
        after: { ip: ctx.ip, attempts },
      }),
    );
    if (attempts >= MAX_CODE_ATTEMPTS) throw new LdapSignInError("Too many wrong codes. Sign in again.", "expired");
    throw new LdapSignInError(
      "That code isn't right. Check the time on your phone, and try the newest code.",
      "bad_code",
    );
  }
  await db.verification.delete({ where: { id: row.id } });
  await mutate(systemActor(), async (tx) => {
    if (pending.step === "enroll") {
      await tx.authenticator.upsert({
        where: { userId: pending.userId },
        create: { userId: pending.userId, secretEnc: encrypt(secret), lastUsedStep: BigInt(step) },
        update: { secretEnc: encrypt(secret), lastUsedStep: BigInt(step) },
      });
      await audit(tx, { action: "auth.authenticator.enroll", entityType: "user", entityId: pending.userId });
    } else {
      await tx.authenticator.update({ where: { userId: pending.userId }, data: { lastUsedStep: BigInt(step) } });
      await audit(tx, { action: "auth.ldap.totp_ok", entityType: "user", entityId: pending.userId });
    }
  });
  await finishSignIn(pending.userId, { method: "ldap+totp", ip: ctx.ip, now });
  return { userId: pending.userId, enrolled: pending.step === "enroll" };
}

// ─────────────────────────────────────────────── Admin: a lost phone

/** Removes a person's authenticator; their next network sign-in sets up a new one. */
export async function resetAuthenticator(actor: Actor, userId: string) {
  if (!can(actor, "admin.resetAuthenticator")) throw new ForbiddenError();
  return mutate(actor, async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { name: true } });
    if (!user) throw new NotFoundError("User not found.");
    const { count } = await tx.authenticator.deleteMany({ where: { userId } });
    if (!count) return unchanged();
    await tx.session.deleteMany({ where: { userId } });
    await audit(tx, {
      action: "auth.authenticator.reset",
      entityType: "user",
      entityId: userId,
      summary: `Reset ${user.name}'s authenticator (signed out everywhere)`,
    });
  });
}
