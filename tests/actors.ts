import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, SYSTEM_USERS, type Actor } from "@/server/actor";

/** Test actors. They act as the SYSTEM user row (audit FK) but with the given roles. */
export function testActor(roles: Role[], groupIds: string[] = []): Actor {
  const all: Role[] = ["REQUESTER", ...roles];
  return {
    kind: "user",
    userId: SYSTEM_USERS.system.id,
    displayName: `test ${roles.join("+") || "requester"}`,
    roles: all,
    groupIds,
    principalKeys: principalKeysFor(all, groupIds),
  };
}
