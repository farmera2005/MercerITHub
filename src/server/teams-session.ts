import "server-only";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "./actor";
import { constantTimeEqual, mac } from "./crypto";
import { loadActor } from "./load-actor";
import { getSetting } from "./settings";

/**
 * The Teams tab's session (PLAN.md §13.2 "The tab"): set once Teams single sign-on checks out, for
 * pages under /teams only. A signed value (the user and when it ends), not a row: the account is
 * read on every request, so turning someone off ends it at once, and it lasts 8 hours at most.
 * It's a third-party cookie inside Teams, so SameSite=None and Partitioned (CHIPS).
 *
 * Whoever holds it is a requester and nothing more: the tab shows what the person sees as a
 * requester, and the rest of IT Hub ignores this cookie (src/server/session.ts).
 */
export const TEAMS_COOKIE = "ith_teams";
export const TEAMS_SESSION_SECONDS = 8 * 3600;
/** The tab's pages and its own API (sign-in, files). */
export const TEAMS_COOKIE_PATH = "/teams";
const PURPOSE = "teams-session";

export function teamsSessionToken(userId: string, now = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify({ u: userId, exp: Math.floor(now / 1000) + TEAMS_SESSION_SECONDS }),
  ).toString("base64url");
  return `${payload}.${mac(PURPOSE, payload)}`;
}

/** The user a session token is for, if it's ours and hasn't ended. */
export function readTeamsSession(token: string | undefined, now = Date.now()): { userId: string } | null {
  if (!token || token.length > 512) return null;
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined || !constantTimeEqual(sig, mac(PURPOSE, payload))) return null;
  try {
    const { u, exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: unknown; exp?: unknown };
    if (typeof u !== "string" || typeof exp !== "number" || exp * 1000 <= now) return null;
    return { userId: u };
  } catch {
    return null;
  }
}

/** The Set-Cookie value; `clear` ends it. */
export function teamsSessionCookie(token: string | null): string {
  return [
    `${TEAMS_COOKIE}=${token ?? ""}`,
    `Path=${TEAMS_COOKIE_PATH}`,
    `Max-Age=${token ? TEAMS_SESSION_SECONDS : 0}`,
    "HttpOnly",
    "Secure",
    "SameSite=None",
    "Partitioned",
  ].join("; ");
}

/** The person as the tab sees them: requester rights only, acting through Teams. */
export async function teamsActor(userId: string): Promise<Actor | null> {
  const actor = await loadActor(userId);
  if (!actor || actor.kind !== "user" || actor.isBreakGlass) return null;
  const roles: Role[] = ["REQUESTER"];
  return { ...actor, roles, principalKeys: principalKeysFor(roles, actor.groupIds), via: "teams" };
}

/** The tab's actor from its cookie, while Teams is on in IT Hub. */
export async function teamsActorFromCookie(token: string | undefined): Promise<Actor | null> {
  const session = readTeamsSession(token);
  if (!session || !(await getSetting("teams.enabled"))) return null;
  return teamsActor(session.userId);
}

/** Route handlers under /teams/api, which the proxy doesn't run for: the cookie from the request. */
export async function teamsActorFromRequest(request: Request): Promise<Actor | null> {
  const cookie = request.headers.get("cookie") ?? "";
  const token = cookie
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${TEAMS_COOKIE}=`))
    ?.slice(TEAMS_COOKIE.length + 1);
  return teamsActorFromCookie(token);
}
