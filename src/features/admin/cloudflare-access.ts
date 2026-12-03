import "server-only";
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { config } from "@/server/config";

/**
 * Cloudflare Access tokens (decision 44). Cloudflare signs one for every request it lets through
 * to the tunnel and sends it in Cf-Access-Jwt-Assertion; IT Hub checks it itself, so the site is
 * never on the internet without Access, even if the Access application is missing or misconfigured.
 */
export const ACCESS_HEADER = "cf-access-jwt-assertion";

export interface AccessApp {
  /** The Zero Trust team domain, e.g. mercerlandmark.cloudflareaccess.com. */
  team: string;
  /** The Access application's AUD tag. */
  aud: string;
}

export type AccessVerdict = { ok: true; email?: string } | { ok: false; reason: string };

const keySets = new Map<string, JWTVerifyGetKey>();

/** Where the team's signing keys are (Cloudflare rotates them; jose caches and refetches). */
export function certsUrl(team: string): URL {
  return new URL(config().CLOUDFLARE_ACCESS_CERTS_URL ?? `https://${team}/cdn-cgi/access/certs`);
}

function keySetFor(team: string): JWTVerifyGetKey {
  let set = keySets.get(team);
  if (!set) {
    set = createRemoteJWKSet(certsUrl(team), { timeoutDuration: 5_000, cacheMaxAge: 60 * 60_000 });
    keySets.set(team, set);
  }
  return set;
}

/** Tokens already verified, until they expire: every page load brings dozens of requests. */
const verified = new Map<string, { exp: number; email?: string }>();
const MAX_CACHED = 2_000;

export function resetAccessCacheForTests(): void {
  keySets.clear();
  verified.clear();
}

export async function verifyAccessToken(token: string | null | undefined, app: AccessApp): Promise<AccessVerdict> {
  if (!token) return { ok: false, reason: "The request has no Cloudflare Access token." };
  const cacheKey = `${app.team}|${app.aud}|${token}`;
  const hit = verified.get(cacheKey);
  if (hit && hit.exp * 1000 > Date.now()) return { ok: true, email: hit.email };
  try {
    const { payload } = await jwtVerify(token, keySetFor(app.team), {
      issuer: `https://${app.team}`,
      audience: app.aud,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
    });
    const email = typeof payload.email === "string" ? payload.email : undefined;
    if (verified.size >= MAX_CACHED) verified.clear();
    verified.set(cacheKey, { exp: payload.exp!, email });
    return { ok: true, email };
  } catch (err) {
    return { ok: false, reason: explain(err) };
  }
}

function explain(err: unknown): string {
  // JWTExpired is a kind of JWTClaimValidationFailed: check it first.
  if (err instanceof errors.JWTExpired) return "The Cloudflare Access token has expired.";
  if (err instanceof errors.JWTClaimValidationFailed) {
    if (err.claim === "aud") return "The Cloudflare Access token is for another Access application (AUD tag).";
    if (err.claim === "iss") return "The Cloudflare Access token is from another Zero Trust team.";
    return `The Cloudflare Access token's ${err.claim} claim isn't valid.`;
  }
  if (err instanceof errors.JWKSNoMatchingKey || err instanceof errors.JWSSignatureVerificationFailed) {
    return "The Cloudflare Access token isn't signed by this Zero Trust team.";
  }
  if (err instanceof errors.JWKSTimeout || err instanceof errors.JWKSInvalid) return KEYS_UNREACHABLE;
  if (err instanceof errors.JOSEError) return "The Cloudflare Access token isn't valid.";
  // fetch failed: no route to Cloudflare, or the firewall blocks it.
  return KEYS_UNREACHABLE;
}

export const KEYS_UNREACHABLE =
  "Cloudflare Access's signing keys couldn't be fetched: the web container needs HTTPS to the team domain.";
