import "server-only";
import type { Actor } from "./actor";

/**
 * Resolves the Actor for a request from the session cookie or an API bearer token.
 * Implemented with Better Auth in Phase 1 §7.3; until then every request is anonymous.
 */
export async function resolveActor(_request: Request): Promise<Actor | null> {
  return null;
}
