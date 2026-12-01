import "server-only";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { randomToken, sha256Hex } from "@/server/crypto";
import { db } from "@/server/db";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { mutate, unchanged } from "@/server/mutate";
import type { Role } from "@/generated/prisma/enums";
import { CreateApiTokenInput } from "./schemas";

/**
 * Scoped API tokens (Admin → API tokens) for the integrations: "ith_<prefix>_<secret>", stored
 * as a SHA-256 hash and shown once. Each token acts as its own SYSTEM service user, limited to
 * its scopes; with a tickets scope that user works tickets as an agent would (can() still applies).
 */

function assertAdmin(actor: Actor) {
  if (!can(actor, "admin.apiTokens")) throw new ForbiddenError();
}

export async function listApiTokens(actor: Actor) {
  assertAdmin(actor);
  return db.apiToken.findMany({
    orderBy: [{ revokedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
    select: {
      id: true,
      name: true,
      tokenPrefix: true,
      scopes: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      createdAt: true,
      createdBy: { select: { name: true } },
    },
  });
}

export async function createApiToken(actor: Actor, raw: CreateApiTokenInput, now = new Date()) {
  assertAdmin(actor);
  const input = CreateApiTokenInput.parse(raw);
  const prefix = randomToken(9)
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 12)
    .padEnd(8, "x");
  const token = `ith_${prefix}_${randomToken(32)}`;
  const roles: Role[] = input.scopes.some((s) => s.startsWith("tickets:")) ? ["AGENT"] : [];
  return mutate(actor, async (tx) => {
    const serviceUser = await tx.user.create({
      data: {
        kind: "SYSTEM",
        name: `API: ${input.name}`,
        email: `api-${prefix.toLowerCase()}@ithub.invalid`,
        roles,
      },
    });
    const row = await tx.apiToken.create({
      data: {
        name: input.name,
        tokenPrefix: prefix,
        tokenHash: sha256Hex(token),
        scopes: [...new Set(input.scopes)],
        createdById: actor.userId,
        serviceUserId: serviceUser.id,
        expiresAt: input.expiresInDays ? new Date(now.getTime() + input.expiresInDays * 86_400_000) : null,
      },
    });
    await audit(tx, {
      action: "api_token.create",
      entityType: "api_token",
      entityId: row.id,
      summary: `API token "${input.name}" (${prefix}) with ${input.scopes.join(", ")}`,
      after: { scopes: input.scopes, expiresAt: row.expiresAt?.toISOString() ?? null },
    });
    // The token itself is returned once and never stored or logged.
    return { id: row.id, token, prefix };
  });
}

export async function revokeApiToken(actor: Actor, id: string, now = new Date()) {
  assertAdmin(actor);
  return mutate(actor, async (tx) => {
    const row = await tx.apiToken.findUnique({ where: { id } });
    if (!row) throw new NotFoundError("Token not found.");
    if (row.revokedAt) return unchanged();
    await tx.apiToken.update({ where: { id }, data: { revokedAt: now } });
    await tx.user.update({ where: { id: row.serviceUserId }, data: { isActive: false } });
    await audit(tx, {
      action: "api_token.revoke",
      entityType: "api_token",
      entityId: id,
      summary: `Revoked API token "${row.name}" (${row.tokenPrefix})`,
    });
  });
}
