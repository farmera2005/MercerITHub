import "server-only";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { genericOAuth, twoFactor, username, type GenericOAuthConfig } from "better-auth/plugins";
import { decodeJwt } from "jose";
import { alertBreakGlass } from "@/features/admin/breakglass-alerts";
import { withAd } from "@/features/integrations/ad/client";
import { rolesFromGroups } from "@/features/integrations/ad/ldap-utils";
import { adActive, loadAdSettings } from "@/features/integrations/ad/settings";
import type { Role } from "@/generated/prisma/enums";
import { ldapSignIn } from "./auth-ldap";
import { evaluateEntraClaims } from "@/features/integrations/entra/claims";
import { systemActor } from "./actor";
import { audit } from "./audit";
import { config, readSecret } from "./config";
import { sha256Hex } from "./crypto";
import { db } from "./db";
import { breakGlassPolicy } from "./breakglass-policy";
import { entraDiscoveryUrl, entraReady, loadEntraSettings, NO_ENTRA, type EntraSettings } from "./entra";
import { logger } from "./logger";
import { mutate } from "./mutate";
import { cidrList, clientIp, ipInList, viaCloudflare } from "./net";
import { appUrls, invalidateSiteSettings, loadSiteSettings, microsoftSignInElsewhere, requestOrigin } from "./site";

export const ENTRA_PROVIDER_ID = "entra";
export const SESSION_IDLE_SECONDS = 8 * 3600;

/** Paths Better Auth would expose that this app never uses (no self sign-up, no password resets). */
const DISABLED_PATHS = [
  "/sign-up/email",
  "/sign-in/email",
  "/request-password-reset",
  "/reset-password",
  "/reset-password/:token",
  "/change-password",
  "/change-email",
  "/update-user",
  "/update-session",
  "/delete-user",
  "/delete-user/callback",
  "/link-social",
  "/unlink-account",
  "/get-access-token",
  "/refresh-token",
  "/account-info",
  "/is-username-available",
  "/send-verification-email",
  "/verify-email",
  "/two-factor/disable",
  "/two-factor/send-otp",
  "/two-factor/verify-otp",
  "/two-factor/generate-backup-codes",
];

function requestIp(ctx: { request?: Request; headers?: Headers }): string | undefined {
  const headers = ctx.request?.headers ?? ctx.headers;
  return headers ? clientIp(headers) : undefined;
}

/** Records a break-glass event: audit row + a warn-level log line SolarWinds can alert on. */
async function breakglassEvent(action: string, detail: Record<string, unknown>): Promise<void> {
  logger.warn({ event: `auth.breakglass.${action}`, ...detail }, `break-glass ${action}`);
  try {
    await mutate(systemActor(), async (tx) => {
      await audit(tx, {
        action: `auth.breakglass.${action}`,
        entityType: "user",
        entityId: typeof detail.userId === "string" ? detail.userId : null,
        summary: `Break-glass ${action}${detail.username ? ` (${String(detail.username)})` : ""}`,
        after: detail,
      });
      await alertBreakGlass(tx, action, detail);
    });
  } catch (err) {
    logger.error({ err }, "failed to audit break-glass event");
  }
}

/**
 * A Microsoft sign-in's roles when AD sign-in is on: the person's AD groups through the role
 * mapping (none if they aren't in AD). "unchanged" when AD can't be reached (the roles from the
 * last sign-in or sync stay); null when AD sign-in is off (Entra app roles apply, decision 2).
 */
async function adRolesFor(email: string): Promise<{ roles: Role[]; guid: string | null } | "unchanged" | null> {
  const s = await loadAdSettings();
  if (!adActive(s)) return null;
  try {
    return await withAd(s, async (ad) => {
      const p = await ad.findPersonByEmail(email);
      if (!p || !p.enabled) return { roles: [], guid: null };
      return { roles: rolesFromGroups(await ad.groupsOf(p), s.roleGroups), guid: p.guid };
    });
  } catch (err) {
    logger.warn({ err }, "Microsoft sign-in: AD unreachable; keeping the roles from the last sign-in or sync");
    return "unchanged";
  }
}

/**
 * Applies the verified ID token of a fresh Entra sign-in to our user row (roles, oid, name,
 * email, last login), audits it, then wipes the stored tokens: we never need them again.
 * Runs after Better Auth creates the session; a fresh `idToken` on the account marks a new sign-in.
 */
async function applyEntraSignIn(userId: string, tenantId: string): Promise<void> {
  const account = await db.account.findFirst({
    where: { userId, providerId: ENTRA_PROVIDER_ID, idToken: { not: null } },
  });
  if (!account?.idToken) return;
  const verdict = evaluateEntraClaims(decodeJwt(account.idToken), { tenantId });
  if (!verdict.ok) {
    await db.session.deleteMany({ where: { userId } });
    throw new APIError("FORBIDDEN", { message: "Sign-in refused.", code: verdict.reason });
  }
  const { profile } = verdict;
  // With AD sign-in on (decision 34c), roles come from AD groups whichever way someone signs in.
  const fromAd = await adRolesFor(profile.email);
  await mutate(systemActor(), async (tx) => {
    const before = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { roles: true, isActive: true } });
    const roles = fromAd === "unchanged" ? before.roles : fromAd ? fromAd.roles : profile.roles;
    // Link the AD identity unless another IT Hub account already has it.
    const guid =
      fromAd &&
      fromAd !== "unchanged" &&
      fromAd.guid &&
      !(await tx.user.findFirst({ where: { adObjectGuid: fromAd.guid, NOT: { id: userId } }, select: { id: true } }))
        ? fromAd.guid
        : null;
    if (!before.isActive)
      throw new APIError("FORBIDDEN", { message: "This account is disabled.", code: "account_disabled" });
    await tx.user.update({
      where: { id: userId },
      data: {
        kind: "ENTRA",
        entraObjectId: profile.entraObjectId,
        email: profile.email,
        name: profile.name,
        emailVerified: true,
        roles,
        ...(guid ? { adObjectGuid: guid } : {}),
        lastLoginAt: new Date(),
      },
    });
    await tx.account.update({
      where: { id: account.id },
      data: {
        idToken: null,
        accessToken: null,
        refreshToken: null,
        accessTokenExpiresAt: null,
        refreshTokenExpiresAt: null,
      },
    });
    await audit(tx, {
      action: "auth.login",
      entityType: "user",
      entityId: userId,
      after: { method: "entra", roles, rolesFrom: fromAd === null ? "entra" : "ad" },
    });
    const sortedBefore = [...before.roles].sort().join(",");
    if (sortedBefore !== [...roles].sort().join(",")) {
      await audit(tx, {
        action: "user.roles.change",
        entityType: "user",
        entityId: userId,
        summary: fromAd === null ? "App roles changed in Entra ID" : "Roles changed in Active Directory",
        before: { roles: before.roles },
        after: { roles },
      });
    }
  });
}

/**
 * Where Better Auth serves: one address (static), the site's address plus the internet address
 * of the Cloudflare Tunnel (decision 44: either host, each with its own redirect URI and cookies),
 * or, before an address is enforced, whatever host the browser used.
 */
function baseUrlOptions(urls: string[] | undefined) {
  if (urls?.length === 1) {
    const url = urls[0]!;
    return { baseURL: url, trustedOrigins: [url], advanced: {} };
  }
  if (urls?.length) {
    const allHttps = urls.every((u) => u.startsWith("https://"));
    return {
      baseURL: {
        allowedHosts: urls.map((u) => new URL(u).host),
        protocol: allHttps ? ("https" as const) : ("auto" as const),
      },
      trustedOrigins: urls,
      // X-Forwarded-Host/Proto come from Caddy, the only way in; one cookie name for both hosts.
      advanced: { trustedProxyHeaders: true, useSecureCookies: allHttps },
    };
  }
  return {
    baseURL: { allowedHosts: ["*"], protocol: "auto" as const },
    trustedOrigins: (request?: Request) => [request ? requestOrigin(request.headers) : undefined],
    // No enforced address yet: plain cookie names, so a session works over HTTP and HTTPS alike
    // and survives saving an HTTPS address mid-setup; X-Forwarded-Proto/Host come from Caddy,
    // the only way in. With the address enforced: Secure "__Secure-" cookies for HTTPS.
    advanced: { useSecureCookies: false, trustedProxyHeaders: true },
  };
}

function createAuth(opts: { forScripts?: boolean; entra: EntraSettings; urls?: string[] }) {
  const { entra } = opts;
  const where = baseUrlOptions(opts.urls);
  const c = config();
  const secret = readSecret("auth_secret");
  if (!secret && c.NODE_ENV === "production") throw new Error("auth_secret is not configured");

  const entraProvider: GenericOAuthConfig = {
    providerId: ENTRA_PROVIDER_ID,
    name: "Microsoft",
    discoveryUrl: entraDiscoveryUrl(entra.tenantId, c),
    clientId: entra.clientId ?? "not-configured",
    clientSecret: entra.clientSecret ?? "not-configured",
    scopes: ["openid", "profile", "email"],
    pkce: true,
    authentication: "post",
    requireIdTokenVerification: true,
    // Entra's `sub` is per-app; the object id is the stable identity.
    accountSubject: ({ profile }) => String(profile.oid),
    // Use the verified ID token's claims (tid, oid, acct, roles), not the userinfo endpoint.
    async getUserInfo(tokens) {
      if (!tokens.idToken) return null;
      const claims = decodeJwt(tokens.idToken) as Record<string, unknown>;
      const email = String(claims.email ?? claims.preferred_username ?? "").toLowerCase();
      return { ...claims, email, name: String(claims.name ?? email), emailVerified: true };
    },
    overrideUserInfo: true,
    // Signing out of the hub must not sign people out of Microsoft 365 everywhere.
    disableProviderLogout: true,
  };

  return betterAuth({
    appName: c.APP_NAME,
    // Until the address is enforced (a fresh install, and during the setup wizard): whatever host
    // and scheme the browser used, as Caddy reports them. Afterwards only the address (decision 25)
    // and the internet address (decision 44).
    baseURL: where.baseURL,
    secret: secret ?? "development-only-auth-secret-change-me-0000",
    trustedOrigins: where.trustedOrigins,
    database: prismaAdapter(db, { provider: "postgresql" }),
    disabledPaths: DISABLED_PATHS,
    emailAndPassword: { enabled: false },
    session: {
      expiresIn: SESSION_IDLE_SECONDS, // idle timeout: each request within updateAge extends it
      updateAge: 30 * 60,
    },
    account: {
      encryptOAuthTokens: true,
      accountLinking: { enabled: true, trustedProviders: [ENTRA_PROVIDER_ID] },
    },
    advanced: {
      cookiePrefix: "ithub",
      database: { generateId: "uuid" }, // Prisma's @default(uuid(7)) fills ids
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
      ...where.advanced,
    },
    rateLimit: {
      window: 60,
      max: 300,
      customRules: {
        // Only a redirect to Microsoft (no password here), and a site behind NAT shares one
        // address: a busy morning there mustn't run into the limit.
        "/sign-in/social": { window: 60, max: 600 },
        "/sign-in/username": { window: 60, max: 5 },
        "/two-factor/*": { window: 60, max: 10 },
      },
    },
    user: {
      // Gate every provisioning path. Entra: tenant members only, no guests (decision 2a);
      // nothing else may create users through Better Auth.
      async validateUserInfo({ source }) {
        if (source.method === "oauth" && source.oauth?.providerId === ENTRA_PROVIDER_ID) {
          const verdict = evaluateEntraClaims(source.oauth.profile, { tenantId: c.ENTRA_TENANT_ID ?? "" });
          if (!verdict.ok) {
            logger.warn({ reason: verdict.reason }, "Entra sign-in refused");
            return { error: verdict.reason, errorDescription: "Your account can't sign in to this app." };
          }
          const existing = await db.user.findFirst({
            where: { entraObjectId: verdict.profile.entraObjectId },
            select: { isActive: true },
          });
          if (existing && !existing.isActive) return { error: "account_disabled" };
          return;
        }
        if (source.action === "create-user") return { error: "signup_disabled" };
      },
    },
    databaseHooks: {
      session: {
        create: {
          after: async (session) => {
            await applyEntraSignIn(session.userId, entra.tenantId ?? "");
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // With remote access working, Microsoft sign-in happens only at the internet address,
        // over Cloudflare's HTTPS (decision 44); its redirect URI is the one registered there.
        if (ctx.path === "/sign-in/social" && ctx.request) {
          invalidateSiteSettings(); // fresh: the first visit through the tunnel moves it at once
          const elsewhere = microsoftSignInElsewhere(await loadSiteSettings(), ctx.request.headers);
          if (elsewhere)
            throw new APIError("FORBIDDEN", {
              message: `Sign in with Microsoft at ${elsewhere}.`,
              code: "MICROSOFT_ELSEWHERE",
            });
          return;
        }
        const isBreakglassPath = ctx.path === "/sign-in/username" || ctx.path.startsWith("/two-factor/");
        if (!isBreakglassPath || !ctx.request) return; // server-side calls (CLI) skip the gate
        const ip = requestIp(ctx);
        const username = typeof ctx.body?.username === "string" ? ctx.body.username : undefined;
        const policy = await breakGlassPolicy();
        // Never through the Cloudflare Tunnel (decision 44), whatever the allowed addresses are.
        const tunnel = viaCloudflare(ctx.request.headers);
        if (!policy.enabled || tunnel || !ipInList(ip, cidrList(policy.allowed))) {
          await breakglassEvent("blocked", {
            ip,
            username,
            reason: !policy.enabled ? "disabled" : tunnel ? "tunnel" : "ip_not_allowed",
          });
          throw new APIError("FORBIDDEN", { message: "Break-glass sign-in is not available here." });
        }
        if (ctx.path === "/sign-in/username" && username) {
          const user = await db.user.findUnique({
            where: { username: username.toLowerCase() },
            select: { kind: true, twoFactorEnabled: true, isActive: true },
          });
          // Only fully set-up break-glass accounts (password + TOTP) may use password sign-in.
          if (!user || user.kind !== "BREAK_GLASS" || !user.twoFactorEnabled || !user.isActive) {
            await breakglassEvent("password_failed", { ip, username, reason: "not_breakglass_or_no_totp" });
            throw new APIError("UNAUTHORIZED", { message: "Invalid username or password." });
          }
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (!ctx.request) return;
        const returned = ctx.context.returned;
        const failed = returned instanceof Error;
        const ip = requestIp(ctx);
        if (ctx.path === "/sign-in/username") {
          const username = typeof ctx.body?.username === "string" ? ctx.body.username : undefined;
          await breakglassEvent(failed ? "password_failed" : "password_ok", { ip, username });
        } else if (ctx.path === "/two-factor/verify-totp" || ctx.path === "/two-factor/verify-backup-code") {
          const userId = ctx.context.newSession?.user.id;
          await breakglassEvent(failed ? "totp_failed" : "login", {
            ip,
            userId,
            method: ctx.path.endsWith("backup-code") ? "backup_code" : "totp",
          });
          if (!failed && userId) {
            await db.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
          }
        }
      }),
    },
    plugins: [
      // No provider until Entra is configured: a fresh install runs break-glass only, without
      // Better Auth trying (and logging failures for) a discovery URL with an empty tenant.
      genericOAuth({ config: entraReady(entra) ? [entraProvider] : [] }),
      username({ minUsernameLength: 3, maxUsernameLength: 64 }),
      twoFactor({ issuer: c.APP_NAME, skipVerificationOnEnable: true }),
      ldapSignIn(), // AD accounts (decision 34); answers "not set up" while AD is off
      ...(opts.forScripts ? [] : [nextCookies()]), // nextCookies must stay last
    ],
  });
}

type Auth = ReturnType<typeof createAuth>;
const globalForAuth = globalThis as unknown as { __ithubAuth?: { key: string; auth: Auth } };

/** Changes whenever the Microsoft sign-in settings or the address do (the secret only as a hash). */
function authKey(e: EntraSettings, urls: string[] | undefined): string {
  return [e.tenantId ?? "", e.clientId ?? "", e.clientSecret ? sha256Hex(e.clientSecret) : "", ...(urls ?? [])].join(
    "|",
  );
}

/**
 * The Better Auth instance, created on first use (never at import/build time) and rebuilt when
 * the Microsoft sign-in settings or the site's address change, e.g. after the setup wizard saves them.
 */
export async function getAuth(): Promise<Auth> {
  const [entra, urls] = await Promise.all([loadEntraSettings(), appUrls()]);
  const key = authKey(entra, urls);
  if (globalForAuth.__ithubAuth?.key !== key) globalForAuth.__ithubAuth = { key, auth: createAuth({ entra, urls }) };
  return globalForAuth.__ithubAuth.auth;
}

/**
 * An instance for server-side account setup (CLI scripts, the first-visit page, tests): no
 * Next.js cookies, no Entra. It never serves a browser, so its base URL is only nominal.
 */
export function createScriptAuth() {
  return createAuth({ forScripts: true, entra: NO_ENTRA, urls: ["http://localhost"] });
}
