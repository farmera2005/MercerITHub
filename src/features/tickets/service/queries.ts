import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { Actor } from "@/server/actor";
import { can, rolesWith, ticketScope, visibleIds } from "@/server/authz";
import { db } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { pageUrl } from "@/features/docs/urls";
import { redis } from "@/server/queue";
import { logger } from "@/server/logger";
import { TicketFilter } from "../schemas";
import { DONE, FINAL, parseTicketKey, ticketKey } from "../state-machines";
import { accessOf, findTicketId } from "./tickets";

/**
 * What the agent workspace and the portal read (PLAN.md §10.3.5): queues, the ticket page, the
 * people picker and who else has a ticket open. Every query is limited by ticketScope(actor) or
 * can(actor, "ticket.view").
 */

export const PAGE_SIZE = 50;
const BREACHING_WINDOW_MS = 2 * 3600_000;

const OPEN: Prisma.TicketWhereInput = { status: { notIn: [...DONE, ...FINAL] } };

function statusWhere(status: "open" | "done" | "closed" | "any"): Prisma.TicketWhereInput {
  if (status === "open") return OPEN;
  if (status === "done") return { status: { in: [...DONE] } };
  if (status === "closed") return { status: { in: [...FINAL] } };
  return {};
}

/** Tickets matching full-text words, by id (Prisma can't query tsvector). */
async function matchingIds(q: string): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM tickets
    WHERE tsv @@ websearch_to_tsquery('english', search_text(${q})) AND deleted_at IS NULL
    ORDER BY ts_rank(tsv, websearch_to_tsquery('english', search_text(${q}))) DESC
    LIMIT 500`;
  return rows.map((r) => r.id);
}

async function whereFor(actor: Actor, f: TicketFilter, now: Date): Promise<Prisma.TicketWhereInput> {
  const and: Prisma.TicketWhereInput[] = [ticketScope(actor), { deletedAt: null }];
  const agent = can(actor, "tickets.work");
  switch (f.queue) {
    case "mine":
      and.push(
        agent ? { assigneeId: actor.userId } : { OR: [{ requesterId: actor.userId }, { onBehalfOfId: actor.userId }] },
      );
      break;
    case "unassigned":
      and.push({ assigneeId: null });
      break;
    case "breaching": {
      const soon = new Date(now.getTime() + BREACHING_WINDOW_MS);
      and.push(OPEN, { OR: [{ responseDueAt: { lte: soon } }, { resolutionDueAt: { lte: soon } }] });
      break;
    }
    case "group":
      if (f.groupId) and.push({ assignmentGroupId: f.groupId });
      break;
    default:
      break;
  }
  and.push(statusWhere(f.status ?? "open"));
  if (f.type) and.push({ type: f.type });
  if (f.priority) and.push({ priority: f.priority });
  if (f.assigneeId) and.push({ assigneeId: f.assigneeId });
  if (f.siteId) and.push({ siteId: f.siteId });
  if (f.q) {
    const key = parseTicketKey(f.q);
    if (key && /^\s*(INC|REQ|PRB|CHG)[-\s]?\d+\s*$/i.test(f.q)) and.push({ type: key.type, number: key.number });
    else and.push({ id: { in: await matchingIds(f.q) } });
  }
  return { AND: and };
}

const ORDER: Record<NonNullable<TicketFilter["sort"]>, Prisma.TicketOrderByWithRelationInput[]> = {
  due: [
    { responseDueAt: { sort: "asc", nulls: "last" } },
    { resolutionDueAt: { sort: "asc", nulls: "last" } },
    { priority: "asc" },
    { createdAt: "asc" },
  ],
  priority: [{ priority: "asc" }, { createdAt: "asc" }],
  updated: [{ updatedAt: "desc" }],
  created: [{ createdAt: "desc" }],
};

const ROW = {
  id: true,
  type: true,
  number: true,
  title: true,
  status: true,
  pendingReason: true,
  priority: true,
  channel: true,
  isMajorIncident: true,
  createdAt: true,
  updatedAt: true,
  responseDueAt: true,
  resolutionDueAt: true,
  requester: { select: { id: true, name: true } },
  assignee: { select: { id: true, name: true } },
  assignmentGroup: { select: { id: true, name: true } },
  site: { select: { id: true, name: true } },
  slas: { select: { kind: true, breachedAt: true, metAt: true, pausedAt: true, dueAt: true } },
} satisfies Prisma.TicketSelect;

export type TicketRow = Prisma.TicketGetPayload<{ select: typeof ROW }> & { key: string };

export async function listTickets(actor: Actor, raw: TicketFilter, now = new Date(), pageSize = PAGE_SIZE) {
  const f = TicketFilter.parse(raw);
  const where = await whereFor(actor, f, now);
  const [rows, total] = await Promise.all([
    db.ticket.findMany({
      where,
      select: ROW,
      orderBy: ORDER[f.sort],
      skip: (f.page - 1) * pageSize,
      take: pageSize,
    }),
    db.ticket.count({ where }),
  ]);
  return { rows: rows.map((r) => ({ ...r, key: ticketKey(r) })), total, page: f.page, pageSize };
}

/** The numbers next to each queue. */
export async function queueCounts(actor: Actor, now = new Date()) {
  const count = async (f: TicketFilter) => db.ticket.count({ where: await whereFor(actor, f, now) });
  const groups = await db.group.findMany({
    where: { isAssignmentGroup: true, isActive: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  const [mine, unassigned, breaching, ...perGroup] = await Promise.all([
    count({ queue: "mine" }),
    count({ queue: "unassigned" }),
    count({ queue: "breaching" }),
    ...groups.map((g) => count({ queue: "group", groupId: g.id })),
  ]);
  return { mine, unassigned, breaching, groups: groups.map((g, i) => ({ ...g, open: perGroup[i]! })) };
}

/** Personal queues and shared ones. */
export function listSavedFilters(actor: Actor) {
  return db.savedFilter.findMany({
    where: { OR: [{ ownerId: actor.userId }, { ownerId: null }] },
    orderBy: [{ ownerId: { sort: "asc", nulls: "first" } }, { sortOrder: "asc" }, { name: "asc" }],
  });
}

// ─────────────────────────────────────────────── The ticket page

const USER = { select: { id: true, name: true, email: true, jobTitle: true, phone: true } } as const;
const TICKET_REF = { select: { id: true, type: true, number: true, title: true, status: true } } as const;
const LIVE_REF = { select: { ...TICKET_REF.select, deletedAt: true } } as const;
const KNOWN_ERROR_PAGE = {
  select: {
    id: true,
    title: true,
    slug: true,
    deletedAt: true,
    publishedRevisionId: true,
    book: { select: { slug: true } },
  },
} as const;

export async function getTicketDetail(actor: Actor, idOrKey: string) {
  const id = await findTicketId(db, idOrKey);
  if (!id) throw new NotFoundError("Ticket not found.");
  const t = await db.ticket.findFirst({
    where: { id, deletedAt: null },
    include: {
      participants: { include: { user: USER } },
      approvals: {
        orderBy: { step: "asc" },
        include: { approver: USER, decidedBy: USER, group: { select: { id: true, name: true } } },
      },
      requester: { select: { ...USER.select, department: true, site: { select: { name: true } } } },
      onBehalfOf: USER,
      createdBy: USER,
      assignee: USER,
      resolvedBy: USER,
      assignmentGroup: { select: { id: true, name: true } },
      site: { select: { id: true, name: true } },
      division: { select: { id: true, name: true } },
      service: { select: { id: true, name: true } },
      category: { select: { id: true, name: true } },
      subcategory: { select: { id: true, name: true } },
      catalogItem: { select: { id: true, name: true } },
      comments: {
        orderBy: { createdAt: "asc" },
        include: {
          author: { select: { id: true, name: true, roles: true } },
          attachments: { where: { deletedAt: null } },
        },
      },
      attachments: { where: { deletedAt: null, commentId: null } },
      // Related tickets in the recycle bin aren't shown (decision 12d).
      linksOut: { where: { to: { deletedAt: null } }, include: { to: TICKET_REF } },
      linksIn: { where: { from: { deletedAt: null } }, include: { from: TICKET_REF } },
      parent: LIVE_REF,
      children: { where: { deletedAt: null }, ...TICKET_REF },
      mergedInto: LIVE_REF,
      pageLinks: {
        include: { page: { select: { id: true, title: true, slug: true, book: { select: { slug: true } } } } },
      },
      tasks: { orderBy: { sortOrder: "asc" }, include: { assignee: USER, doneBy: USER } },
      slas: { include: { policy: { select: { name: true, calendar: { select: { name: true, timezone: true } } } } } },
      slaEvents: { orderBy: { occurredAt: "asc" } },
      timeEntries: { orderBy: { workedOn: "desc" }, include: { user: { select: { id: true, name: true } } } },
      taggings: { include: { tag: true } },
      problemDetails: { include: { knownErrorPage: KNOWN_ERROR_PAGE } },
    },
  });
  if (!t) throw new NotFoundError("Ticket not found.");
  const access = accessOf(t);
  if (!can(actor, "ticket.view", access)) throw new NotFoundError("Ticket not found.");
  const internal = can(actor, "ticket.viewInternal", access);

  // Docs pages cited on the ticket: only those this person can see.
  const pages = t.pageLinks.length ? await visibleIds(actor, "PAGE") : new Set<string>();
  // Everyone's view of the ticket's progress: when it moved through each status.
  const statusEvents = await db.auditEvent.findMany({
    where: { entityType: "ticket", entityId: t.id, action: { in: ["ticket.create", "ticket.status"] } },
    orderBy: { occurredAt: "asc" },
    select: { occurredAt: true, action: true, after: true },
  });
  const timeline = statusEvents.map((e) => ({
    at: e.occurredAt,
    status: ((e.after as { status?: string } | null)?.status ?? "NEW") as typeof t.status,
  }));
  const activity = internal
    ? await db.auditEvent.findMany({
        where: { entityType: "ticket", entityId: t.id },
        orderBy: { occurredAt: "asc" },
        take: 200,
        select: { id: true, action: true, summary: true, occurredAt: true, actor: { select: { name: true } } },
      })
    : [];

  // Problems (PLAN §13.1 G): an incident shows the problems behind it, with their workarounds;
  // a problem shows its incidents. Agents only.
  const causedBy =
    internal && t.type === "INCIDENT"
      ? await db.ticket.findMany({
          where: {
            type: "PROBLEM",
            deletedAt: null,
            linksIn: { some: { fromTicketId: t.id, kind: "CAUSED_BY" } },
          },
          orderBy: { number: "asc" },
          select: {
            ...TICKET_REF.select,
            problemDetails: { select: { rootCause: true, workaround: true, knownErrorPage: KNOWN_ERROR_PAGE } },
          },
        })
      : [];
  const knownErrorPages = [
    t.problemDetails?.knownErrorPage,
    ...causedBy.map((p) => p.problemDetails?.knownErrorPage),
  ].filter((x): x is NonNullable<typeof x> => !!x && !x.deletedAt);
  const visiblePages = knownErrorPages.length ? await visibleIds(actor, "PAGE") : new Set<string>();
  const pageRef = (p: (typeof knownErrorPages)[number] | null | undefined) =>
    p && !p.deletedAt && visiblePages.has(p.id)
      ? { id: p.id, title: p.title, url: pageUrl(p.book.slug, p.slug), live: !!p.publishedRevisionId }
      : null;
  const problem =
    internal && t.type === "PROBLEM"
      ? {
          rootCause: t.problemDetails?.rootCause ?? null,
          workaround: t.problemDetails?.workaround ?? null,
          knownErrorAt: t.problemDetails?.knownErrorAt ?? null,
          knownErrorPage: pageRef(t.problemDetails?.knownErrorPage),
          incidents: t.linksIn
            .filter((l) => l.kind === "CAUSED_BY" && l.from.type === "INCIDENT")
            .map((l) => ({ id: l.from.id, key: ticketKey(l.from), title: l.from.title, status: l.from.status })),
        }
      : null;

  // Emails whose reply had quoted history or a signature cut: agents can open the full original.
  const originals = internal
    ? await db.emailMessage.findMany({
        where: { ticketId: t.id, direction: "INBOUND", bodyCut: true },
        select: { id: true, commentId: true },
      })
    : [];

  return {
    ...t,
    key: ticketKey(t),
    parent: t.parent?.deletedAt ? null : t.parent,
    mergedInto: t.mergedInto?.deletedAt ? null : t.mergedInto,
    originals,
    canUpdate: can(actor, "ticket.update", access),
    canReply: can(actor, "ticket.reply", access),
    canNote: can(actor, "ticket.note", access),
    canRate: can(actor, "ticket.rate", access),
    internal,
    comments: internal ? t.comments : t.comments.filter((c) => c.visibility === "PUBLIC" && !c.isSystem),
    pageLinks: t.pageLinks.filter((l) => pages.has(l.page.id)),
    slas: internal ? t.slas : [],
    slaEvents: internal ? t.slaEvents : [],
    timeEntries: internal ? t.timeEntries : [],
    activity,
    timeline,
    problem,
    causedBy: causedBy.map((p) => ({
      id: p.id,
      key: ticketKey(p),
      title: p.title,
      status: p.status,
      rootCause: p.problemDetails?.rootCause ?? null,
      workaround: p.problemDetails?.workaround ?? null,
      knownErrorPage: pageRef(p.problemDetails?.knownErrorPage),
    })),
  };
}

export type TicketDetail = Awaited<ReturnType<typeof getTicketDetail>>;

/** Requesters: their tickets, newest first (the portal's "My tickets"). */
export async function myTickets(actor: Actor, opts: { open?: boolean } = {}) {
  const rows = await db.ticket.findMany({
    where: {
      deletedAt: null,
      OR: [
        { requesterId: actor.userId },
        { onBehalfOfId: actor.userId },
        { participants: { some: { userId: actor.userId } } },
      ],
      ...(opts.open === undefined ? {} : opts.open ? OPEN : { status: { in: [...DONE, ...FINAL] } }),
    },
    orderBy: { updatedAt: "desc" },
    take: 100,
    select: {
      id: true,
      type: true,
      number: true,
      title: true,
      status: true,
      updatedAt: true,
      createdAt: true,
      csatScore: true,
    },
  });
  return rows.map((r) => ({ ...r, key: ticketKey(r) }));
}

/** Open major incidents, for the banner everyone sees. */
export async function openMajorIncidents() {
  const rows = await db.ticket.findMany({
    where: { isMajorIncident: true, deletedAt: null, ...OPEN },
    orderBy: { createdAt: "desc" },
    take: 3,
    select: { id: true, type: true, number: true, title: true, createdAt: true },
  });
  return rows.map((r) => ({ ...r, key: ticketKey(r) }));
}

// ─────────────────────────────────────────────── People picker

/**
 * Active people by name or email: the requester lookup, CC and mentions for agents; for everyone
 * else, the directory lookup of a request form's person fields (name, email and title only).
 */
export async function searchPeople(actor: Actor, q: string, opts: { agentsOnly?: boolean } = {}) {
  const term = q.trim();
  if (term.length < 2) return [];
  if (!can(actor, "tickets.work")) {
    return db.user.findMany({
      where: {
        isActive: true,
        kind: "ENTRA",
        OR: [{ name: { contains: term, mode: "insensitive" } }, { email: { contains: term, mode: "insensitive" } }],
      },
      orderBy: { name: "asc" },
      take: 10,
      select: { id: true, name: true, email: true, jobTitle: true },
    });
  }
  return db.user.findMany({
    where: {
      isActive: true,
      kind: { not: "SYSTEM" },
      OR: [{ name: { contains: term, mode: "insensitive" } }, { email: { contains: term, mode: "insensitive" } }],
      ...(opts.agentsOnly ? { roles: { hasSome: rolesWith("tickets.work") } } : {}),
    },
    orderBy: { name: "asc" },
    take: 10,
    select: { id: true, name: true, email: true, jobTitle: true, department: true, site: { select: { name: true } } },
  });
}

// ─────────────────────────────────────────────── Who else has the ticket open (collision warning)

const PRESENCE_TTL_S = 40;

/**
 * Records that the actor has the ticket open (and whether they're writing a reply), and returns
 * the others. Redis keys expire by themselves; the page pings every 15 seconds.
 */
export async function pingPresence(actor: Actor, ticketId: string, replying: boolean) {
  const key = `ithub:presence:ticket:${ticketId}`;
  try {
    const r = redis();
    const now = Date.now();
    await r.hset(key, actor.userId, JSON.stringify({ name: actor.displayName, replying, at: now }));
    await r.expire(key, PRESENCE_TTL_S);
    const all = await r.hgetall(key);
    const others: Array<{ name: string; replying: boolean }> = [];
    for (const [userId, v] of Object.entries(all)) {
      const p = JSON.parse(v) as { name: string; replying: boolean; at: number };
      if (now - p.at > PRESENCE_TTL_S * 1000) {
        await r.hdel(key, userId);
        continue;
      }
      if (userId !== actor.userId) others.push({ name: p.name, replying: p.replying });
    }
    return others;
  } catch (err) {
    logger.warn({ err }, "presence unavailable");
    return [];
  }
}
