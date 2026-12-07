import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import type { Actor } from "./actor";
import { getAuth } from "./auth";
import { sha256Hex, constantTimeEqual } from "./crypto";
import { db } from "./db";
import { loadActor } from "./load-actor";
import { TEAMS_COOKIE, teamsActorFromCookie } from "./teams-session";
import { PATH_HEADER, SURFACE_HEADER } from "@/lib/surface";

export { loadActor };
import { UnauthorizedError } from "./errors";

/**
 * API bearer tokens: "ith_<prefix>_<secret>". Looked up by prefix, compared by SHA-256.
 * The token acts as its SYSTEM service user, limited to its scopes.
 */
async function actorFromBearer(token: string): Promise<Actor | null> {
  const m = /^ith_([A-Za-z0-9]{8,16})_([A-Za-z0-9_-]{20,})$/.exec(token);
  if (!m) return null;
  const row = await db.apiToken.findUnique({ where: { tokenPrefix: m[1] } });
  if (!row || row.revokedAt || (row.expiresAt && row.expiresAt < new Date())) return null;
  if (!constantTimeEqual(row.tokenHash, sha256Hex(token))) return null;
  const actor = await loadActor(row.serviceUserId);
  if (!actor) return null;
  void db.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  return { ...actor, kind: "api_token", apiTokenId: row.id, scopes: row.scopes };
}

/** Resolves the Actor for an API request: bearer token first, then the session cookie. */
export async function resolveActor(request: Request): Promise<Actor | null> {
  const authz = request.headers.get("authorization");
  if (authz?.startsWith("Bearer ")) {
    const actor = await actorFromBearer(authz.slice(7).trim());
    if (!actor) throw new UnauthorizedError("Invalid or expired API token.");
    return actor;
  }
  const session = await (await getAuth()).api.getSession({ headers: request.headers });
  return session ? loadActor(session.user.id) : null;
}

/**
 * The signed-in Actor for server components and server actions (memoised per request).
 *
 * Pages under /teams (the Teams tab) and the server actions they call go by the tab's own session
 * only, as a requester; every other page goes by the browser session only and ignores the tab's.
 * The proxy decides which (src/lib/surface.ts). It doesn't run for /api, so there a request could
 * claim the tab itself, but that only ever swaps a session for the same person's narrower one.
 */
export const getActor = cache(async (): Promise<Actor | null> => {
  const requestHeaders = await headers(); // read first: marks the render as dynamic
  if (requestHeaders.get(SURFACE_HEADER) === "teams")
    return teamsActorFromCookie((await cookies()).get(TEAMS_COOKIE)?.value);
  const session = await (await getAuth()).api.getSession({ headers: requestHeaders });
  return session ? loadActor(session.user.id) : null;
});

/** Pages under /teams: the tab's person, or its sign-in page, which comes back here afterwards. */
export async function requireTeamsActor(): Promise<Actor> {
  const actor = await getActor();
  if (actor?.via === "teams") return actor;
  const back = (await headers()).get(PATH_HEADER) ?? "/teams";
  redirect(`/teams/tab?next=${encodeURIComponent(back)}`);
}

/** Like getActor(), but sends anonymous visitors to the sign-in page. */
export async function requireActor(): Promise<Actor> {
  const actor = await getActor();
  if (!actor) redirect("/sign-in");
  return actor;
}
