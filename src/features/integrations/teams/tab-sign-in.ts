import "server-only";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { loadSiteSettings } from "@/server/site";
import { REFUSALS } from "./handlers";
import { applicationIdUri, TAB_SCOPE } from "./sign-on";
import { noteTeamsUse, resolveTeamsPerson, type TeamsPerson } from "./people";
import { loadTeamsSettings } from "./settings";

/**
 * The tab's single sign-on (PLAN.md §13.2 "The tab"): Teams gives the tab a Microsoft token for
 * the person signed in to Teams, issued to IT Hub's sign-in app (its Application ID URI and the
 * `access_as_user` scope). IT Hub checks it against Microsoft's signing keys for your tenant, finds
 * the person as the bot does (people.ts), and the session route sets the tab's cookie.
 */

/** Log-style records for Admin → Teams (not audited, like the bot's last activity). */
export const LAST_TAB_SIGN_IN_KEY = "teams.lastTabSignIn";
export const LAST_TAB_ERROR_KEY = "teams.lastTabSignInError";

export interface TabTokenTrust {
  tenantId: string;
  /** Microsoft sign-in's app: v2 tokens name it as the audience. */
  clientId: string;
  /** api://<internet address>/<client ID>: v1 tokens name it as the audience. */
  appIdUri?: string;
  /** Microsoft's login address, or the Teams stand-in's in development and tests. */
  loginEndpoint: string;
  /** Microsoft's own v1 issuer is accepted too (not the stand-in's). */
  microsoft: boolean;
}

export interface TabClaims {
  oid: string;
  tid: string;
  name?: string;
  /** preferred_username, upn or email: what the person signs in to Microsoft with. */
  emails: string[];
  guest: boolean;
}

export class TabSignInError extends Error {
  constructor(
    message: string,
    readonly status: 401 | 403 | 503,
    /** What Admin → Teams shows (never the token). */
    readonly detail = message,
  ) {
    super(message);
  }
}

const jwksCache = new Map<string, JWTVerifyGetKey>();
function keysFor(url: string): JWTVerifyGetKey {
  let keys = jwksCache.get(url);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(url), { timeoutDuration: 5_000, cooldownDuration: 30_000 });
    jwksCache.set(url, keys);
  }
  return keys;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** Checks a Teams single sign-on token: signed by Microsoft for your tenant, for IT Hub's app, the tab's scope. */
export async function verifyTabToken(
  token: string,
  trust: TabTokenTrust,
  keys: JWTVerifyGetKey = keysFor(`${trust.loginEndpoint}/${trust.tenantId}/discovery/v2.0/keys`),
): Promise<TabClaims> {
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, keys, {
      algorithms: ["RS256"],
      issuer: [
        `${trust.loginEndpoint}/${trust.tenantId}/v2.0`,
        ...(trust.microsoft ? [`https://sts.windows.net/${trust.tenantId}/`] : []),
      ],
      audience: [trust.clientId, ...(trust.appIdUri ? [trust.appIdUri] : [])],
      clockTolerance: 120,
      maxTokenAge: "1d",
    }));
  } catch (err) {
    const why =
      err instanceof errors.JWTClaimValidationFailed
        ? `the token's ${err.claim} isn't IT Hub's (${err.reason})`
        : err instanceof errors.JWTExpired
          ? "the token has expired"
          : err instanceof errors.JWKSNoMatchingKey || err instanceof errors.JWSSignatureVerificationFailed
            ? "the token isn't signed by Microsoft for your tenant"
            : err instanceof errors.JOSEError
              ? `the token couldn't be checked (${err.code})`
              : `Microsoft's signing keys couldn't be fetched (${(err as Error).message})`;
    throw new TabSignInError("Your Teams sign-in couldn't be checked.", 401, why);
  }
  const tid = str(payload.tid);
  const oid = str(payload.oid);
  if (tid?.toLowerCase() !== trust.tenantId.toLowerCase())
    throw new TabSignInError(REFUSALS["other-tenant"], 403, "a sign-in from another tenant");
  if (!oid || !GUID.test(oid)) throw new TabSignInError("Your Teams sign-in couldn't be checked.", 401, "no oid");
  const scopes = (str(payload.scp) ?? "").split(" ");
  if (!scopes.includes(TAB_SCOPE))
    throw new TabSignInError(
      "Your Teams sign-in couldn't be checked.",
      401,
      `the token doesn't have the ${TAB_SCOPE} scope (scopes: ${scopes.filter(Boolean).join(", ") || "none"})`,
    );
  const emails = [payload.preferred_username, payload.upn, payload.email].map(str).filter((x): x is string => !!x);
  const idp = str(payload.idp);
  // A guest's token names their home directory as idp (and acct is 1 when that claim is on).
  const guest =
    payload.acct === 1 ||
    (!!idp && ![`https://sts.windows.net/${tid}/`, `${trust.loginEndpoint}/${tid}/v2.0`].includes(idp.toLowerCase())) ||
    emails.some((e) => e.toLowerCase().includes("#ext#"));
  return { oid: oid.toLowerCase(), tid, name: str(payload.name), emails, guest };
}

/** What the tab's sign-in needs: Teams on, Microsoft sign-in set up. */
export async function tabTokenTrust(): Promise<TabTokenTrust> {
  const [s, site] = await Promise.all([loadTeamsSettings(), loadSiteSettings()]);
  if (!s.enabled) throw new TabSignInError("IT Hub's Teams app is turned off.", 503, "Teams is off in IT Hub");
  if (!s.tenantId || !s.signInClientId)
    throw new TabSignInError("IT Hub's Teams app isn't set up yet.", 503, "Microsoft sign-in isn't set up");
  const loginEndpoint = s.cloud.loginEndpoint.replace(/\/$/, "");
  return {
    tenantId: s.tenantId,
    clientId: s.signInClientId,
    appIdUri: site.internetUrl ? applicationIdUri(site.internetUrl, s.signInClientId) : undefined,
    loginEndpoint,
    microsoft: loginEndpoint === "https://login.microsoftonline.com",
  };
}

/** The bot's words (handlers.ts), so the app says the same in the chat and the tab. */
const STATUS: Record<Extract<TeamsPerson, { ok: false }>["reason"], 401 | 403> = {
  "other-tenant": 403,
  guest: 403,
  inactive: 403,
  unknown: 401,
};

async function note(key: string, value: Record<string, string>) {
  await db.systemState
    .upsert({ where: { key }, create: { key, value }, update: { value } })
    .catch((err: unknown) => logger.warn({ err }, "couldn't note a Teams tab sign-in"));
}

/**
 * The tab's sign-in: the token checked, the person found (or added as a requester, as Microsoft
 * sign-in would). Returns the user to start the tab's session for.
 */
export async function signInToTab(
  token: string,
  opts: { trust?: TabTokenTrust; keys?: JWTVerifyGetKey } = {},
): Promise<{ userId: string }> {
  try {
    const trust = opts.trust ?? (await tabTokenTrust());
    const claims = await verifyTabToken(token, trust, opts.keys);
    const person = await resolveTeamsPerson(
      { tenantId: claims.tid, aadObjectId: claims.oid, name: claims.name },
      trust.tenantId,
      async () => ({
        name: claims.name,
        email: claims.emails.find((e) => e.includes("@")),
        userPrincipalName: claims.emails.find((e) => e.includes("@")),
        userRole: claims.guest ? "guest" : "user",
      }),
    );
    if (!person.ok) {
      throw new TabSignInError(REFUSALS[person.reason], STATUS[person.reason], `refused: ${person.reason}`);
    }
    await noteTeamsUse(person.userId);
    await note(LAST_TAB_SIGN_IN_KEY, { at: new Date().toISOString() });
    return { userId: person.userId };
  } catch (err) {
    const e =
      err instanceof TabSignInError
        ? err
        : new TabSignInError("Something went wrong signing you in. Try again.", 503, (err as Error).message);
    if (e.status !== 503 || e.detail !== "Teams is off in IT Hub")
      await note(LAST_TAB_ERROR_KEY, { at: new Date().toISOString(), error: e.detail });
    logger.warn({ reason: e.detail }, "Teams tab sign-in refused");
    throw e;
  }
}
