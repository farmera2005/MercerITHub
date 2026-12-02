import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { NotFoundError } from "@/server/errors";

export const UserListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  role: z.enum(["AGENT", "APPROVER", "KNOWLEDGE_MANAGER", "ADMIN", "NONE"]).optional(),
  status: z.enum(["active", "inactive", "all"]).default("active"),
  page: z.coerce.number().int().min(1).default(1),
});

export const PAGE_SIZE = 50;

export async function listUsers(query: z.output<typeof UserListQuery>) {
  const where: Prisma.UserWhereInput = { kind: { not: "SYSTEM" } };
  if (query.status === "active") where.isActive = true;
  if (query.status === "inactive") where.isActive = false;
  if (query.q) {
    where.OR = [
      { name: { contains: query.q, mode: "insensitive" } },
      { email: { contains: query.q, mode: "insensitive" } },
      { department: { contains: query.q, mode: "insensitive" } },
    ];
  }
  if (query.role === "NONE") where.roles = { isEmpty: true };
  else if (query.role) where.roles = { has: query.role };
  const [total, users] = await Promise.all([
    db.user.count({ where }),
    db.user.findMany({
      where,
      orderBy: [{ name: "asc" }],
      skip: (query.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        name: true,
        email: true,
        kind: true,
        roles: true,
        isActive: true,
        department: true,
        lastLoginAt: true,
        site: { select: { name: true } },
      },
    }),
  ]);
  return { total, users, pageSize: PAGE_SIZE };
}

export async function getUserDetail(id: string) {
  const user = await db.user.findUnique({
    where: { id },
    include: {
      site: true,
      manager: { select: { id: true, name: true } },
      groupMembers: { include: { group: { select: { id: true, name: true, isActive: true } } } },
      authenticator: { select: { createdAt: true } },
    },
  });
  if (!user || user.kind === "SYSTEM") throw new NotFoundError("User not found.");
  const recentEvents = await db.auditEvent.findMany({
    where: { OR: [{ actorId: id }, { entityType: "user", entityId: id }] },
    orderBy: { occurredAt: "desc" },
    take: 25,
    select: { id: true, occurredAt: true, action: true, summary: true, ipAddress: true },
  });
  return { user, recentEvents };
}
