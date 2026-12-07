import type { Role } from "@/generated/prisma/enums";

/**
 * Who is acting. Every request (session or API token) and every background job
 * resolves to an Actor; `can()` and `mutate()` only ever see Actors.
 */
export interface Actor {
  kind: "user" | "system" | "api_token";
  userId: string;
  displayName: string;
  /** App roles. Signed-in users always include REQUESTER. */
  roles: Role[];
  /** Registered groups the user belongs to (used by permission overrides). */
  groupIds: string[];
  /** "role:AGENT", "group:<uuid>": the keys `resolved_permissions` is joined on. */
  principalKeys: string[];
  isBreakGlass?: boolean;
  apiTokenId?: string;
  scopes?: string[];
  /**
   * Signed in through the Teams tab's single sign-on (PLAN.md §13.2 "The tab"): a requester there,
   * whatever roles the person has, and what they do comes in through Teams.
   */
  via?: "teams";
}

/** Well-known SYSTEM users, created by the bootstrap script. */
export const SYSTEM_USERS = {
  system: { id: "00000000-0000-7000-8000-000000000001", name: "System", email: "system@ithub.invalid" },
  bookstackImport: {
    id: "00000000-0000-7000-8000-000000000002",
    name: "BookStack Import",
    email: "bookstack-import@ithub.invalid",
  },
  // NinjaOne tickets (decision 45): what it writes, and the requester of tickets that had none.
  ninjaone: { id: "00000000-0000-7000-8000-000000000003", name: "NinjaOne", email: "ninjaone@ithub.invalid" },
} as const;

export function principalKeysFor(roles: readonly Role[], groupIds: readonly string[]): string[] {
  return [...new Set(roles)].map((r) => `role:${r}`).concat(groupIds.map((g) => `group:${g}`));
}

export function systemActor(which: keyof typeof SYSTEM_USERS = "system"): Actor {
  const u = SYSTEM_USERS[which];
  const roles: Role[] = ["ADMIN"];
  return {
    kind: "system",
    userId: u.id,
    displayName: u.name,
    roles,
    groupIds: [],
    principalKeys: principalKeysFor(roles, []),
  };
}
