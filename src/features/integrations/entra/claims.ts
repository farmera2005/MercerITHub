import { z } from "zod";
import type { Role } from "@/generated/prisma/enums";

/** Entra app role values (as defined on the app registration) → our roles. */
export const APP_ROLE_MAP: Record<string, Exclude<Role, "REQUESTER">> = {
  Agent: "AGENT",
  Approver: "APPROVER",
  KnowledgeManager: "KNOWLEDGE_MANAGER",
  Admin: "ADMIN",
};

export function rolesFromAppRoles(values: readonly string[] | undefined): Exclude<Role, "REQUESTER">[] {
  const mapped = (values ?? []).map((v) => APP_ROLE_MAP[v]).filter((r): r is Exclude<Role, "REQUESTER"> => !!r);
  return [...new Set(mapped)].sort();
}

/** The ID-token claims we rely on. Entra sends many more; they're ignored. */
export const EntraIdTokenClaims = z.object({
  oid: z.uuid(),
  tid: z.uuid(),
  /** Optional claim "acct": 0 = tenant member, 1 = guest. Must be configured on the app registration. */
  acct: z.coerce.number().int().optional(),
  roles: z.array(z.string()).optional(),
  name: z.string().optional(),
  email: z.string().optional(),
  preferred_username: z.string().optional(),
});

export type EntraProfile = {
  entraObjectId: string;
  email: string;
  name: string;
  roles: Exclude<Role, "REQUESTER">[];
};

export type ClaimsVerdict =
  | { ok: true; profile: EntraProfile }
  | { ok: false; reason: "invalid_claims" | "wrong_tenant" | "guest" | "no_email"; detail?: string };

/**
 * Decides whether an Entra ID token may sign in (decision 2a: tenant members only,
 * guests blocked) and extracts the profile. Pure: unit tested without any IdP.
 */
export function evaluateEntraClaims(claims: unknown, opts: { tenantId: string }): ClaimsVerdict {
  const parsed = EntraIdTokenClaims.safeParse(claims);
  if (!parsed.success) return { ok: false, reason: "invalid_claims", detail: z.prettifyError(parsed.error) };
  const c = parsed.data;
  if (c.tid.toLowerCase() !== opts.tenantId.toLowerCase()) return { ok: false, reason: "wrong_tenant" };
  // Missing acct means the optional claim isn't configured. Fail closed.
  if (c.acct !== 0) return { ok: false, reason: "guest" };
  const email = (c.email ?? c.preferred_username ?? "").trim().toLowerCase();
  if (!email || !email.includes("@")) return { ok: false, reason: "no_email" };
  return {
    ok: true,
    profile: {
      entraObjectId: c.oid.toLowerCase(),
      email,
      name: c.name?.trim() || email,
      roles: rolesFromAppRoles(c.roles),
    },
  };
}
