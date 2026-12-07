import "server-only";
import { queueTicketCreated, queueTicketResolved, queueTicketSummary } from "@/features/ai/tickets";
import { queueTeamsItReply, queueTeamsTicketCard } from "@/features/integrations/teams/ticket-hooks";
import { sanitizeHtml } from "@/features/docs/content/sanitize";
import type { Level, TicketStatus, TicketType } from "@/generated/prisma/enums";
import type { Prisma, Ticket } from "@/generated/prisma/client";
import { systemActor, type Actor } from "@/server/actor";
import { audit, changedFields } from "@/server/audit";
import { can, rolesWith, type TicketAccess } from "@/server/authz";
import { db, type Tx } from "@/server/db";
import { z } from "zod";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@/server/errors";
import { logger } from "@/server/logger";
import { mutate, unchanged } from "@/server/mutate";
import { getSetting } from "@/server/settings";
import {
  AddCommentInput,
  ChangeStatusInput,
  CreateTicketInput,
  LinkTicketsInput,
  MacroAction,
  MergeInput,
  PageLinkInput,
  RateInput,
  SplitInput,
  TimeEntryInput,
  UpdateTicketInput,
} from "../schemas";
import { addBusinessMinutes, scheduleFor } from "../sla/business-time";
import { calendarDayMinutes } from "../sla/calendar-day";
import { effectiveImpact, priorityFor, type Matrix } from "../sla/seasons";
import {
  canMove,
  DONE,
  FINAL,
  initialStatus,
  PAUSES_SLA,
  parseTicketKey,
  STATUS_LABELS,
  ticketKey,
} from "../state-machines";
import { htmlToText, preview } from "../text";
import { claimAttachments } from "./files";
import { absoluteUrl } from "../email/outgoing";
import { notify, type NotifyInput } from "./notify";
import { cancelClocks, loadSeasons, markMet, pauseClocks, recalculateClocks, resumeClocks, startClocks } from "./sla";

/**
 * Tickets (PLAN.md §10.2, §10.3.3): every change is one transaction with its audit event, its
 * SLA clock effects and its notifications. Permissions: can(actor, "ticket.*", access).
 */

const day = (d: Date) => d.toISOString().slice(0, 10);
const link = (t: { type: TicketType; number: number }) => `/tickets/${ticketKey(t)}`;
const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

// ─────────────────────────────────────────────── Loading and access

const ACCESS_INCLUDE = {
  participants: { select: { userId: true } },
  approvals: { select: { approverId: true, groupId: true } },
} as const;

type WithAccess = { requesterId: string; onBehalfOfId: string | null } & {
  participants: Array<{ userId: string | null }>;
  approvals: Array<{ approverId: string | null; groupId: string | null }>;
};

export function accessOf(t: WithAccess): TicketAccess {
  return {
    type: "TICKET",
    requesterId: t.requesterId,
    onBehalfOfId: t.onBehalfOfId,
    participantIds: t.participants.map((p) => p.userId).filter((x): x is string => !!x),
    approverIds: t.approvals.map((a) => a.approverId).filter((x): x is string => !!x),
    approverGroupIds: t.approvals.map((a) => a.groupId).filter((x): x is string => !!x),
  };
}

/** A ticket by id or key ("INC-000123"), if the actor may see it; 404 otherwise. */
export async function findTicketId(client: Tx | typeof db, idOrKey: string): Promise<string | null> {
  if (/^[0-9a-f-]{36}$/i.test(idOrKey)) return idOrKey;
  const k = parseTicketKey(idOrKey);
  if (!k) return null;
  const t = await client.ticket.findUnique({ where: { type_number: k }, select: { id: true } });
  return t?.id ?? null;
}

export async function loadForUpdate(
  tx: Tx,
  actor: Actor,
  id: string,
  action: "ticket.update" | "ticket.reply" | "ticket.note" | "ticket.rate" | "ticket.confirm" | "ticket.view",
) {
  const t = await tx.ticket.findFirst({ where: { id, deletedAt: null }, include: ACCESS_INCLUDE });
  if (!t) throw new NotFoundError("Ticket not found.");
  const access = accessOf(t);
  if (!can(actor, "ticket.view", access)) throw new NotFoundError("Ticket not found.");
  if (!can(actor, action, access)) throw new ForbiddenError();
  return t;
}

// ─────────────────────────────────────────────── Priority and references

async function loadMatrix(tx: Tx): Promise<Matrix> {
  const m = { HIGH: {}, MEDIUM: {}, LOW: {} } as Matrix;
  for (const r of await tx.priorityRule.findMany()) m[r.impact][r.urgency] = r.priority;
  return m;
}

async function priorityOf(
  tx: Tx,
  f: { impact: Level; urgency: Level; serviceId: string | null; divisionId: string | null },
  now: Date,
) {
  const service = f.serviceId
    ? await tx.service.findUnique({
        where: { id: f.serviceId },
        select: { isHarvestCritical: true, isSiteSystem: true },
      })
    : null;
  const { impact, boosted } = effectiveImpact(f.impact, {
    seasons: await loadSeasons(tx),
    date: day(now),
    divisionId: f.divisionId,
    service,
  });
  return { priority: priorityFor(await loadMatrix(tx), impact, f.urgency), seasonalBoost: boosted };
}

/** Checks the references a ticket points at and derives the division from the site. */
async function references(
  tx: Tx,
  f: { siteId?: string | null; serviceId?: string | null; categoryId?: string | null; subcategoryId?: string | null },
) {
  const out: { divisionId?: string | null } = {};
  if (f.siteId) {
    const site = await tx.site.findUnique({ where: { id: f.siteId } });
    if (!site) throw new BadRequestError("That site doesn't exist.");
    out.divisionId = site.divisionId;
  } else if (f.siteId === null) out.divisionId = null;
  if (f.serviceId && !(await tx.service.findUnique({ where: { id: f.serviceId } }))) {
    throw new BadRequestError("That service doesn't exist.");
  }
  if (f.categoryId) {
    const c = await tx.category.findUnique({ where: { id: f.categoryId } });
    if (!c || c.parentId) throw new BadRequestError("Pick a top-level category.");
  }
  if (f.subcategoryId) {
    const s = await tx.category.findUnique({ where: { id: f.subcategoryId } });
    if (!s || s.parentId !== f.categoryId) throw new BadRequestError("That subcategory isn't under the category.");
  }
  return out;
}

export async function assertAgent(tx: Tx, userId: string | null | undefined) {
  if (!userId) return;
  const u = await tx.user.findUnique({ where: { id: userId }, select: { roles: true, isActive: true } });
  if (!u || !u.isActive || !u.roles.some((r) => rolesWith("tickets.work").includes(r))) {
    throw new BadRequestError("Tickets can only be assigned to people with the Agent role.");
  }
}

/** The group a new ticket goes to: chosen, else the category's, else the first group (Service Desk). */
async function defaultGroup(tx: Tx, f: { categoryId?: string | null; subcategoryId?: string | null }) {
  for (const id of [f.subcategoryId, f.categoryId]) {
    if (!id) continue;
    const c = await tx.category.findUnique({ where: { id }, select: { defaultGroupId: true } });
    if (c?.defaultGroupId) return c.defaultGroupId;
  }
  const g = await tx.group.findFirst({
    where: { isAssignmentGroup: true, isActive: true },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return g?.id ?? null;
}

const textOf = (html: string) => {
  const clean = sanitizeHtml(html);
  return { html: clean, text: htmlToText(clean) };
};

// ─────────────────────────────────────────────── Create

export interface CreateOptions {
  /** Intake by the system (email) or the Teams bot: the channel, and the requester the sender resolved to. */
  channel?: "EMAIL" | "API" | "TEAMS";
  requesterId?: string;
  emailConversationId?: string;
  /** Links the new ticket to another one (a reply to a closed ticket). */
  relatedTo?: string;
  /** A catalog request: the item, its answers and its routing. */
  catalog?: {
    itemId: string;
    formData: Record<string, unknown>;
    assignmentGroupId?: string | null;
    serviceId?: string | null;
    categoryId?: string | null;
  };
  now?: Date;
}

export async function createTicket(actor: Actor, raw: CreateTicketInput, opts: CreateOptions = {}) {
  const input = CreateTicketInput.parse(raw);
  if (!can(actor, "tickets.work")) {
    // Requesters raise tickets for themselves (or for someone, as on-behalf-of); the rest is IT's.
    if (input.requesterId && input.requesterId !== actor.userId) throw new ForbiddenError();
    if (input.type === "PROBLEM") throw new ForbiddenError();
    if (input.impact || input.assigneeId || input.assignmentGroupId || input.channel || input.resolvedOnFirstContact) {
      throw new ForbiddenError();
    }
  }
  return mutate(actor, (tx) => createTicketTx(tx, actor, input, opts));
}

/**
 * createTicket inside the caller's mutate(), after its permission checks (catalog requests add
 * their approvals in the same transaction).
 */
export async function createTicketTx(
  tx: Tx,
  actor: Actor,
  /** Changes come from the change form (changes.ts), which passes type CHANGE. */
  input: Omit<z.output<typeof CreateTicketInput>, "type"> & { type: TicketType },
  opts: CreateOptions = {},
) {
  const now = opts.now ?? new Date();
  const agent = can(actor, "tickets.work");
  const { html, text } = textOf(input.descriptionHtml);
  const requesterId = opts.requesterId ?? (agent ? input.requesterId : undefined) ?? actor.userId;
  const requester = await tx.user.findUnique({ where: { id: requesterId } });
  if (!requester) throw new BadRequestError("Pick who the ticket is from.");
  const siteId = input.siteId ?? requester.siteId;
  const serviceId = input.serviceId ?? opts.catalog?.serviceId ?? null;
  const categoryId = input.categoryId ?? opts.catalog?.categoryId ?? null;
  const refs = await references(tx, { ...input, siteId, serviceId, categoryId });
  await assertAgent(tx, input.assigneeId);
  const impact = input.impact ?? "LOW";
  const divisionId = refs.divisionId ?? null;
  const { priority, seasonalBoost } = await priorityOf(
    tx,
    { impact, urgency: input.urgency, serviceId, divisionId },
    now,
  );
  const assignmentGroupId =
    input.assignmentGroupId ?? opts.catalog?.assignmentGroupId ?? (await defaultGroup(tx, { ...input, categoryId }));
  // The Teams tab is the portal inside Teams: what comes in through it came in through Teams.
  const channel = opts.channel ?? input.channel ?? (actor.via === "teams" ? "TEAMS" : "PORTAL");
  const firstContact = input.resolvedOnFirstContact;
  let status: TicketStatus = initialStatus(input.type);
  if (input.assigneeId && input.type === "INCIDENT") status = "ASSIGNED";
  if (firstContact) status = input.type === "INCIDENT" ? "RESOLVED" : "FULFILLED";

  const t = await tx.ticket.create({
    data: {
      type: input.type,
      number: 0, // next in the type's sequence (trigger)
      title: input.title,
      descriptionHtml: html,
      descriptionText: text,
      status,
      channel,
      requesterId,
      onBehalfOfId: input.onBehalfOfId,
      createdById: actor.kind === "system" ? null : actor.userId,
      siteId,
      divisionId,
      serviceId,
      categoryId,
      subcategoryId: input.subcategoryId,
      catalogItemId: opts.catalog?.itemId,
      formData: opts.catalog?.formData as Prisma.InputJsonValue | undefined,
      impact,
      impactConfirmed: agent && !!input.impact,
      urgency: input.urgency,
      priority,
      seasonalBoost,
      assignmentGroupId,
      assigneeId: input.assigneeId ?? (firstContact && agent ? actor.userId : null),
      emailConversationId: opts.emailConversationId,
      firstContactResolution: !!firstContact,
      ...(firstContact
        ? {
            resolutionCode: firstContact.code,
            resolutionNotes: firstContact.notes,
            resolvedAt: now,
            resolvedById: actor.userId,
          }
        : {}),
      createdAt: now,
    },
  });
  const key = ticketKey(t);
  if (t.type === "PROBLEM") await tx.problemDetails.create({ data: { ticketId: t.id } });
  for (const userId of new Set(input.ccUserIds.filter((u) => u !== requesterId))) {
    await tx.ticketParticipant.create({ data: { ticketId: t.id, userId, role: "CC" } });
  }
  await claimAttachments(tx, actor, input.attachmentIds, { ticketId: t.id });
  if (opts.relatedTo) {
    await tx.ticketLink.create({
      data: { fromTicketId: t.id, toTicketId: opts.relatedTo, kind: "RELATED", createdById: actor.userId },
    });
  }
  await startClocks(tx, t, now);
  // Logged by IT while talking to the person: that's the first response.
  if (agent && (channel === "PHONE" || channel === "WALK_UP")) await markMet(tx, t.id, "RESPONSE", now);
  if (firstContact) {
    await markMet(tx, t.id, "RESPONSE", now);
    await markMet(tx, t.id, "RESOLUTION", now);
  }
  await audit(tx, {
    action: "ticket.create",
    entityType: "ticket",
    entityId: t.id,
    summary: `${key} created: ${t.title}`,
    after: { type: t.type, channel, priority, status, requesterId, assignmentGroupId, assigneeId: t.assigneeId },
  });
  const group = assignmentGroupId
    ? await tx.group.findUnique({
        where: { id: assignmentGroupId },
        select: { members: { select: { userId: true } } },
      })
    : null;
  await notify(tx, {
    userIds: t.assigneeId ? [t.assigneeId] : (group?.members ?? []).map((m) => m.userId),
    actorId: actor.userId,
    event: t.assigneeId ? "ticket.assigned" : "ticket.created",
    title: `${key}: ${t.title}`,
    body: preview(text),
    link: link(t),
    ticketId: t.id,
  });
  if (isInternalRecord(t.type)) {
    // A problem is IT's own record: the agent who raised it needs no confirmation.
  } else if (channel === "EMAIL" || requesterId === actor.userId) {
    // The requester raised it (in the portal or by email): confirm, with the key to reply on.
    if (!opts.catalog) {
      await notify(tx, {
        userIds: [requesterId],
        event: "ticket.received",
        title: `We've received ${key}: ${t.title}`,
        link: link(t),
        ticketId: t.id,
        email: {
          intro: `We've received your ticket. Someone in IT will pick it up; reply to this email to add anything.`,
          html: html,
        },
      });
    }
  } else {
    await notify(tx, {
      userIds: [requesterId],
      actorId: actor.userId,
      event: "ticket.created_for_you",
      title: `IT logged ${key} for you: ${t.title}`,
      link: link(t),
      ticketId: t.id,
      email: { intro: `${actor.displayName} in IT logged this for you:`, html },
    });
  }
  // AI (Phase 3): triage, duplicates and related pages; a ticket resolved on first contact also
  // joins the resolved-ticket corpus. Not for problems and changes (IT's own records).
  if (!isInternalRecord(t.type)) queueTicketCreated(t.id);
  if (firstContact) queueTicketResolved(t.id);
  // Phase 4: a new P1/P2 incident is posted to the IT channel in Teams (only those are queued).
  if (t.type === "INCIDENT") queueTeamsTicketCard(t.id);
  return { id: t.id, key, status: t.status, priority: t.priority };
}

// ─────────────────────────────────────────────── Update fields

export async function updateTicket(actor: Actor, raw: UpdateTicketInput, now = new Date()) {
  const input = UpdateTicketInput.parse(raw);
  return mutate(actor, async (tx) => {
    const t = await loadForUpdate(tx, actor, input.id, "ticket.update");
    if (FINAL.includes(t.status)) throw new ConflictError("This ticket is closed.");
    const next = {
      title: input.title ?? t.title,
      urgency: input.urgency ?? t.urgency,
      impact: input.impact ?? t.impact,
      siteId: input.siteId !== undefined ? input.siteId : t.siteId,
      serviceId: input.serviceId !== undefined ? input.serviceId : t.serviceId,
      categoryId: input.categoryId !== undefined ? input.categoryId : t.categoryId,
      subcategoryId: input.subcategoryId !== undefined ? input.subcategoryId : t.subcategoryId,
      assignmentGroupId: input.assignmentGroupId !== undefined ? input.assignmentGroupId : t.assignmentGroupId,
      assigneeId: input.assigneeId !== undefined ? input.assigneeId : t.assigneeId,
      isMajorIncident: input.isMajorIncident ?? t.isMajorIncident,
    };
    if (next.isMajorIncident && t.type !== "INCIDENT")
      throw new BadRequestError("Only incidents can be major incidents.");
    // A new category clears a subcategory that doesn't belong to it.
    if (input.categoryId !== undefined && input.subcategoryId === undefined && next.categoryId !== t.categoryId) {
      next.subcategoryId = null;
    }
    const refs = await references(tx, next);
    if (next.assigneeId !== t.assigneeId) await assertAgent(tx, next.assigneeId);
    const divisionId = next.siteId === t.siteId ? t.divisionId : (refs.divisionId ?? null);
    const { priority, seasonalBoost } = await priorityOf(tx, { ...next, divisionId }, now);

    let status = t.status;
    if (t.type === "INCIDENT" && next.assigneeId && status === "NEW") status = "ASSIGNED";
    if (t.type === "INCIDENT" && !next.assigneeId && status === "ASSIGNED") status = "NEW";

    const data = {
      ...next,
      divisionId,
      priority,
      seasonalBoost,
      status,
      impactConfirmed: t.impactConfirmed || input.impact !== undefined,
    };
    const diff = changedFields(t as unknown as Record<string, unknown>, data);
    if (!Object.keys(diff.after).length) {
      unchanged();
      return { id: t.id, priority: t.priority };
    }
    const updated = await tx.ticket.update({ where: { id: t.id }, data });
    if (priority !== t.priority) await recalculateClocks(tx, updated, now);
    const key = ticketKey(t);
    await audit(tx, {
      action: "ticket.update",
      entityType: "ticket",
      entityId: t.id,
      summary: `${key} updated`,
      ...diff,
    });
    queueTeamsTicketCard(t.id); // Phase 4: its cards in Teams chats
    if (next.assigneeId && next.assigneeId !== t.assigneeId) {
      await notify(tx, {
        userIds: [next.assigneeId],
        actorId: actor.userId,
        event: "ticket.assigned",
        title: `${key} assigned to you: ${updated.title}`,
        link: link(t),
        ticketId: t.id,
      });
    }
    return { id: t.id, priority };
  });
}

// ─────────────────────────────────────────────── Status

/** Problems and changes: IT's own records, raised by an agent. No confirmation to the "requester", no AI triage. */
export const isInternalRecord = (type: TicketType) => type === "PROBLEM" || type === "CHANGE";

const TYPE_NOUN: Record<TicketType, string> = {
  INCIDENT: "An incident",
  SERVICE_REQUEST: "A request",
  PROBLEM: "A problem",
  CHANGE: "A change",
};

type StatusChange = {
  status: TicketStatus;
  pendingReason?: "USER" | "VENDOR" | "CHANGE";
  resolutionCode?: string;
  resolutionNotes?: string;
};

/**
 * Moves a ticket to a status in the caller's transaction: checks the flow, sets the fields that
 * go with it and drives the SLA clocks. Shared by agents, macros, replies and the auto-close job.
 */
export async function applyStatus(
  tx: Tx,
  actor: Actor,
  t: Ticket,
  change: StatusChange,
  now: Date,
  opts: { reason?: string } = {},
) {
  const from = t.status;
  const to = change.status;
  if (from === to && to !== "PENDING") return false;
  if (from !== to && !canMove(t.type, from, to)) {
    throw new ConflictError(
      `${TYPE_NOUN[t.type]} can't go from ${STATUS_LABELS[from].toLowerCase()} to ${STATUS_LABELS[to].toLowerCase()}.`,
    );
  }
  const data: Prisma.TicketUncheckedUpdateInput = { status: to };
  if (to === "PENDING") data.pendingReason = change.pendingReason ?? "USER";
  else data.pendingReason = null;
  if (to === "RESOLVED" || to === "FULFILLED") {
    const codes = await getSetting("tickets.resolutionCodes");
    if (t.type === "INCIDENT") {
      if (!change.resolutionCode || !codes.includes(change.resolutionCode))
        throw new BadRequestError("Pick a resolution code.");
      if (!change.resolutionNotes) throw new BadRequestError("Say how it was resolved.");
    }
    if (t.type === "PROBLEM" && !change.resolutionNotes) throw new BadRequestError("Say what fixed it for good.");
    Object.assign(data, {
      resolutionCode: change.resolutionCode ?? (t.type === "SERVICE_REQUEST" ? "Fulfilled" : null),
      resolutionNotes: change.resolutionNotes ?? null,
      resolvedAt: now,
      resolvedById: actor.kind === "system" ? null : actor.userId,
    });
  }
  if (FINAL.includes(to)) data.closedAt = now;
  // A rejection (or cancellation) keeps its reason, shown to the requester like a resolution.
  if ((to === "REJECTED" || to === "CANCELLED") && change.resolutionNotes) {
    data.resolutionNotes = change.resolutionNotes;
    data.resolutionCode = to === "REJECTED" ? "Rejected" : "Withdrawn";
  }
  const reopening = DONE.includes(from) && !DONE.includes(to) && !FINAL.includes(to);
  if (reopening) {
    data.reopenCount = t.reopenCount + 1;
    data.resolvedAt = null;
  }
  await tx.ticket.update({ where: { id: t.id }, data });
  if (to === "REJECTED" || to === "CANCELLED") {
    // Nothing left to decide.
    await tx.approval.updateMany({ where: { ticketId: t.id, status: "PENDING" }, data: { status: "CANCELLED" } });
  }
  const sla = { ...t, status: to };

  // SLA clocks
  if (DONE.includes(to)) {
    await markMet(tx, t.id, "RESPONSE", now);
    await markMet(tx, t.id, "RESOLUTION", now);
  } else if (reopening) {
    await resumeClocks(tx, sla, now, { reopen: true });
    if (PAUSES_SLA.includes(to)) await pauseClocks(tx, t.id, now, to);
  } else if (to === "REJECTED" || to === "CANCELLED" || (to === "CLOSED" && !DONE.includes(from))) {
    await cancelClocks(tx, t.id, now, to.toLowerCase());
  } else if (PAUSES_SLA.includes(to) && !PAUSES_SLA.includes(from)) {
    await pauseClocks(
      tx,
      t.id,
      now,
      to === "PENDING" ? `pending (${(data.pendingReason as string).toLowerCase()})` : to.toLowerCase(),
    );
  } else if (!PAUSES_SLA.includes(to) && PAUSES_SLA.includes(from)) {
    await resumeClocks(tx, sla, now);
  }

  const key = ticketKey(t);
  await audit(tx, {
    action: "ticket.status",
    entityType: "ticket",
    entityId: t.id,
    summary: `${key}: ${from.toLowerCase()} → ${to.toLowerCase()}${opts.reason ? ` (${opts.reason})` : ""}`,
    before: { status: from },
    after: { status: to, pendingReason: data.pendingReason, resolutionCode: data.resolutionCode },
  });
  queueTeamsTicketCard(t.id); // Phase 4: its cards in Teams chats
  const tell = (event: string, title: string, body?: string | null, email?: NotifyInput["email"]) =>
    notify(tx, {
      userIds: [t.requesterId, t.onBehalfOfId],
      actorId: actor.userId,
      event,
      title,
      body: body ?? undefined,
      link: link(t),
      ticketId: t.id,
      email,
    });
  if (isInternalRecord(t.type)) {
    // Nobody to tell: the record is IT's own (changes notify their people from the changes service).
  } else if (to === "RESOLVED" || to === "FULFILLED") {
    queueTicketResolved(t.id); // AI (Phase 3): the resolved-ticket corpus
    // "How did we do?": each star opens the ticket with that rating picked; sending it is a
    // click there (mail scanners open every link in a message).
    const stars = await Promise.all(
      [1, 2, 3, 4, 5].map(async (n) => ({
        label: "★".repeat(n),
        href: (await absoluteUrl(`/tickets/${key}?rate=${n}#rate`)) ?? `/tickets/${key}?rate=${n}`,
      })),
    );
    await tell(
      "ticket.resolved",
      `${key} is ${to === "RESOLVED" ? "resolved" : "done"}: ${t.title}`,
      change.resolutionNotes,
      {
        intro: to === "RESOLVED" ? "We've resolved your ticket." : "Your request is done.",
        html: `${change.resolutionNotes ? `<p>${escapeHtml(change.resolutionNotes).replace(/\n/g, "<br>")}</p>` : ""}<p>Still not right? Reply to this email and it reopens. How did we do?</p>`,
        buttons: stars,
      },
    );
  } else if (to === "REJECTED")
    await tell("ticket.rejected", `${key} was rejected: ${t.title}`, change.resolutionNotes);
  else if (to === "PENDING" && data.pendingReason === "USER") {
    await tell("ticket.waiting_for_you", `${key} is waiting for your reply: ${t.title}`, null, {
      intro: "IT is waiting for your answer on this ticket. Reply to this email, or in IT Hub.",
    });
  }
  return true;
}

/** Statuses only a change goes through. */
const CHANGE_ONLY: readonly TicketStatus[] = [
  "DRAFT",
  "ASSESSMENT",
  "SCHEDULED",
  "IMPLEMENTING",
  "REVIEW",
  "FAILED",
  "BACKED_OUT",
];

export async function changeStatus(actor: Actor, raw: ChangeStatusInput, now = new Date()) {
  const input = ChangeStatusInput.parse(raw);
  // A problem's Known error comes with its KB page (PLAN §13.1 G): the problems service makes both.
  if (input.status === "KNOWN_ERROR") {
    const { markKnownError } = await import("./problems");
    const r = await markKnownError(actor, { id: input.id }, now);
    return { id: input.id, status: "KNOWN_ERROR" as const, knownError: r };
  }
  return mutate(actor, async (tx) => {
    const t = await loadForUpdate(tx, actor, input.id, "ticket.update");
    // A change's moves come with approval rounds, its window and its outcome (PLAN §13.1 H).
    if (t.type === "CHANGE") {
      const { moveChangeTx } = await import("./changes");
      return moveChangeTx(tx, actor, t, input, now);
    }
    if (CHANGE_ONLY.includes(input.status))
      throw new BadRequestError(`${TYPE_NOUN[t.type]} doesn't use ${STATUS_LABELS[input.status].toLowerCase()}.`);
    // Approvals are decided by the approver on the approval page (design D), not by a status change.
    if (input.status === "AWAITING_APPROVAL" || input.status === "APPROVED")
      throw new BadRequestError("Approval comes from the approver, on the approval page.");
    if (input.status === "REJECTED" && (await tx.approval.count({ where: { ticketId: t.id, status: "PENDING" } })))
      throw new BadRequestError("It's waiting for approval: the approver rejects it on the approval page.");
    const changed = await applyStatus(tx, actor, t, input, now);
    if (!changed) {
      unchanged();
    }
    if (changed && t.type === "PROBLEM" && input.status === "RESOLVED" && input.resolveIncidents)
      await resolveProblemIncidents(tx, actor, t, input.resolutionNotes!, now);
    // Pending on a change: linked to it, so its agent hears when the change ends.
    if (input.status === "PENDING" && input.pendingReason === "CHANGE" && input.pendingOn) {
      const { linkPendingChangeTx } = await import("./changes");
      await linkPendingChangeTx(tx, actor, t, input.pendingOn);
    }
    return { id: t.id, status: input.status };
  });
}

/**
 * Resolving a problem: its open incidents are resolved too, with the problem's notes (their
 * requesters get the usual resolved message). Code "Fixed", or the first code if that's gone.
 */
async function resolveProblemIncidents(tx: Tx, actor: Actor, problem: Ticket, notes: string, now: Date) {
  const codes = await getSetting("tickets.resolutionCodes");
  const code = codes.includes("Fixed") ? "Fixed" : codes[0]!;
  const incidents = await tx.ticket.findMany({
    where: {
      type: "INCIDENT",
      deletedAt: null,
      status: { notIn: [...DONE, ...FINAL] },
      linksOut: { some: { toTicketId: problem.id, kind: "CAUSED_BY" } },
    },
    orderBy: { number: "asc" },
  });
  for (const inc of incidents) {
    await applyStatus(tx, actor, inc, { status: "RESOLVED", resolutionCode: code, resolutionNotes: notes }, now, {
      reason: `${ticketKey(problem)} resolved`,
    });
  }
  return incidents.length;
}

// ─────────────────────────────────────────────── Replies and notes

export async function addComment(
  actor: Actor,
  raw: AddCommentInput & { mentionIds?: string[] },
  opts: {
    channel?: "EMAIL" | "PORTAL" | "API" | "TEAMS";
    emailMessageId?: string;
    graphMessageId?: string;
    now?: Date;
  } = {},
): Promise<{ commentId: string; ticketId: string; newTicket?: { id: string; key: string } }> {
  const input = AddCommentInput.parse(raw);
  const now = opts.now ?? new Date();
  const { html, text } = textOf(input.bodyHtml);
  if (!text && !input.attachmentIds.length) throw new BadRequestError("Write something first.");
  const isNote = input.visibility === "INTERNAL";

  // A requester's reply to a closed ticket opens a new one (proposal G).
  const closed = await db.ticket.findFirst({
    where: { id: input.ticketId, deletedAt: null, status: { in: [...FINAL] } },
    include: ACCESS_INCLUDE,
  });
  if (
    closed &&
    !isNote &&
    !isInternalRecord(closed.type) &&
    !can(actor, "tickets.work") &&
    can(actor, "ticket.reply", accessOf(closed))
  ) {
    const created = await createTicket(
      actor,
      {
        type: closed.type as "INCIDENT" | "SERVICE_REQUEST",
        title: `Re: ${closed.title}`.slice(0, 200),
        descriptionHtml: html,
        urgency: closed.urgency,
        siteId: closed.siteId,
        serviceId: closed.serviceId,
        attachmentIds: input.attachmentIds,
      },
      {
        relatedTo: closed.id,
        channel: opts.channel === "EMAIL" || opts.channel === "TEAMS" ? opts.channel : undefined,
        now,
      },
    );
    return { commentId: "", ticketId: created.id, newTicket: { id: created.id, key: created.key } };
  }

  return mutate(actor, async (tx) => {
    const t = await loadForUpdate(tx, actor, input.ticketId, isNote ? "ticket.note" : "ticket.reply");
    if (FINAL.includes(t.status)) throw new ConflictError("This ticket is closed. Reopen it, or start a new one.");
    // Problems and changes are IT's own records: nobody outside IT is written to from them.
    if (!isNote && isInternalRecord(t.type))
      throw new BadRequestError(`${t.type === "PROBLEM" ? "Problems" : "Changes"} take internal notes only.`);
    const agent = can(actor, "tickets.work");
    const comment = await tx.ticketComment.create({
      data: {
        ticketId: t.id,
        authorId: actor.kind === "system" ? null : actor.userId,
        visibility: input.visibility,
        channel: opts.channel ?? (actor.via === "teams" ? "TEAMS" : "PORTAL"),
        bodyHtml: html,
        bodyText: text,
        doNotSendToAi: agent && input.doNotSendToAi,
        emailMessageId: opts.emailMessageId,
        graphMessageId: opts.graphMessageId,
        createdAt: now,
      },
    });
    await claimAttachments(tx, actor, input.attachmentIds, { ticketId: t.id, commentId: comment.id });
    queueTicketSummary(t.id); // AI (Phase 3): refresh the thread summary, debounced
    const key = ticketKey(t);
    const fromRequester = !agent;

    if (!isNote && agent && actor.userId !== t.requesterId) await markMet(tx, t.id, "RESPONSE", now);
    // The requester answered: back to work (a pending ticket resumes; a resolved one reopens).
    if (fromRequester && !isNote) {
      const back = t.type === "INCIDENT" ? "IN_PROGRESS" : "FULFILLING";
      if (t.status === "PENDING" || DONE.includes(t.status)) {
        await applyStatus(tx, actor, t, { status: back }, now, { reason: "the requester replied" });
      }
    }
    // Canned response: count it; a macro changes the ticket too (agents only).
    if (input.cannedResponseId && agent) {
      const canned = await tx.cannedResponse.findUnique({ where: { id: input.cannedResponseId } });
      if (canned) {
        await tx.cannedResponse.update({ where: { id: canned.id }, data: { usageCount: { increment: 1 } } });
        await applyMacro(
          tx,
          actor,
          t.id,
          MacroAction.array()
            .catch([])
            .parse(canned.actions ?? []),
          now,
        );
      }
    }
    await audit(tx, {
      action: isNote ? "ticket.note" : "ticket.reply",
      entityType: "ticket",
      entityId: t.id,
      summary: `${isNote ? "Internal note" : "Reply"} on ${key}`,
      after: { commentId: comment.id, attachments: input.attachmentIds.length },
    });
    // Phase 4: the ticket's cards in Teams chats; IT's public reply also arrives there as a message.
    queueTeamsTicketCard(t.id);
    if (!isNote && agent) queueTeamsItReply(t.id, comment.id);

    if (isNote) {
      await notify(tx, {
        userIds: raw.mentionIds ?? [],
        actorId: actor.userId,
        event: "ticket.mentioned",
        title: `${actor.displayName} mentioned you on ${key}`,
        body: preview(text),
        link: link(t),
        ticketId: t.id,
      });
    } else if (agent) {
      // In the app, and by email threaded on the conversation; people copied from outside get it too.
      const external = await tx.ticketParticipant.findMany({
        where: { ticketId: t.id, role: "CC", userId: null, email: { not: null } },
        select: { email: true },
      });
      await notify(tx, {
        userIds: [t.requesterId, t.onBehalfOfId, ...t.participants.map((p) => p.userId)],
        actorId: actor.userId,
        event: "ticket.replied",
        title: `Reply on ${key}: ${t.title}`,
        body: preview(text),
        link: link(t),
        ticketId: t.id,
        email: { intro: `${actor.displayName} replied:`, html, reply: true, cc: external.map((p) => p.email) },
      });
    } else {
      const members = t.assignmentGroupId
        ? (await tx.groupMember.findMany({ where: { groupId: t.assignmentGroupId }, select: { userId: true } })).map(
            (m) => m.userId,
          )
        : [];
      await notify(tx, {
        userIds: t.assigneeId ? [t.assigneeId] : members,
        actorId: actor.userId,
        event: "ticket.requester_replied",
        title: `${actor.displayName} replied on ${key}`,
        body: preview(text),
        link: link(t),
        ticketId: t.id,
      });
    }
    return { commentId: comment.id, ticketId: t.id };
  });
}

async function applyMacro(tx: Tx, actor: Actor, ticketId: string, steps: MacroAction[], now: Date) {
  for (const step of steps) {
    const t = await tx.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    switch (step.field) {
      case "status":
        if (canMove(t.type, t.status, step.value as TicketStatus) || t.status === step.value) {
          const reason = steps.find((s) => s.field === "pendingReason")?.value as "USER" | undefined;
          await applyStatus(tx, actor, t, { status: step.value as TicketStatus, pendingReason: reason }, now, {
            reason: "macro",
          });
        }
        break;
      case "assignmentGroupId":
        await tx.ticket.update({ where: { id: ticketId }, data: { assignmentGroupId: step.value } });
        break;
      case "urgency":
      case "impact": {
        const f = {
          impact: t.impact,
          urgency: t.urgency,
          serviceId: t.serviceId,
          divisionId: t.divisionId,
          [step.field]: step.value as Level,
        };
        const { priority, seasonalBoost } = await priorityOf(tx, f, now);
        const u = await tx.ticket.update({
          where: { id: ticketId },
          data: {
            [step.field]: step.value,
            priority,
            seasonalBoost,
            ...(step.field === "impact" ? { impactConfirmed: true } : {}),
          },
        });
        if (priority !== t.priority) await recalculateClocks(tx, u, now);
        break;
      }
      case "addTag": {
        const tag = await tx.tag.upsert({
          where: { name_value: { name: step.value, value: "" } },
          create: { name: step.value, value: "" },
          update: {},
        });
        const has = await tx.tagging.findFirst({ where: { tagId: tag.id, ticketId } });
        if (!has) await tx.tagging.create({ data: { tagId: tag.id, ticketId } });
        break;
      }
      default:
        break;
    }
  }
}

// ─────────────────────────────────────────────── Links

export async function linkTickets(actor: Actor, raw: { fromId: string; to: string; kind: string }) {
  const input = LinkTicketsInput.parse(raw);
  return mutate(actor, async (tx) => {
    const toId = await findTicketId(tx, input.to);
    if (!toId) throw new NotFoundError(`There's no ticket ${input.to}.`);
    if (input.fromId === toId) throw new BadRequestError("A ticket can't be linked to itself.");
    const from = await loadForUpdate(tx, actor, input.fromId, "ticket.update");
    const to = await loadForUpdate(tx, actor, toId, "ticket.update");
    if (input.kind === "PARENT_OF") {
      if (to.parentId === from.id) {
        unchanged();
        return;
      }
      await tx.ticket.update({ where: { id: to.id }, data: { parentId: from.id } });
    } else {
      const exists = await tx.ticketLink.findFirst({
        where: { fromTicketId: from.id, toTicketId: to.id, kind: input.kind },
      });
      if (exists) throw new ConflictError("Those tickets are already linked that way.");
      await tx.ticketLink.create({
        data: { fromTicketId: from.id, toTicketId: to.id, kind: input.kind, createdById: actor.userId },
      });
    }
    await audit(tx, {
      action: "ticket.link",
      entityType: "ticket",
      entityId: from.id,
      summary: `${ticketKey(from)} ${input.kind.toLowerCase().replace(/_/g, " ")} ${ticketKey(to)}`,
    });
  });
}

export async function unlinkTickets(actor: Actor, raw: { fromId: string; linkId: string }) {
  return mutate(actor, async (tx) => {
    const from = await loadForUpdate(tx, actor, raw.fromId, "ticket.update");
    const l = await tx.ticketLink.findFirst({
      where: { id: raw.linkId, OR: [{ fromTicketId: from.id }, { toTicketId: from.id }] },
    });
    if (!l) throw new NotFoundError("Link not found.");
    await tx.ticketLink.delete({ where: { id: l.id } });
    await audit(tx, {
      action: "ticket.unlink",
      entityType: "ticket",
      entityId: from.id,
      summary: `Removed a link from ${ticketKey(from)}`,
    });
  });
}

/** "Cites KB": a docs page that helped. The agent must be able to see the page. */
export async function linkPage(actor: Actor, raw: { ticketId: string; pageId: string; anchor?: string | null }) {
  const input = PageLinkInput.parse(raw);
  if (!(await can(actor, "view", { type: "PAGE", id: input.pageId }))) throw new NotFoundError("Page not found.");
  return mutate(actor, async (tx) => {
    const t = await loadForUpdate(tx, actor, input.ticketId, "ticket.update");
    const exists = await tx.ticketPageLink.findFirst({
      where: { ticketId: t.id, pageId: input.pageId, anchor: input.anchor ?? null },
    });
    if (exists) {
      unchanged();
      return;
    }
    await tx.ticketPageLink.create({
      data: { ticketId: t.id, pageId: input.pageId, anchor: input.anchor ?? null, createdById: actor.userId },
    });
    await audit(tx, {
      action: "ticket.page_link",
      entityType: "ticket",
      entityId: t.id,
      summary: `${ticketKey(t)} cites a docs page`,
      after: input,
    });
  });
}

export async function unlinkPage(actor: Actor, raw: { ticketId: string; linkId: string }) {
  return mutate(actor, async (tx) => {
    const t = await loadForUpdate(tx, actor, raw.ticketId, "ticket.update");
    const { count } = await tx.ticketPageLink.deleteMany({ where: { id: raw.linkId, ticketId: t.id } });
    if (!count) throw new NotFoundError("Link not found.");
    await audit(tx, {
      action: "ticket.page_unlink",
      entityType: "ticket",
      entityId: t.id,
      summary: `${ticketKey(t)} no longer cites a page`,
    });
  });
}

// ─────────────────────────────────────────────── Merge and split

/** Duplicates close into the target; their people are copied on it so they can follow it. */
export async function mergeTickets(actor: Actor, raw: { targetId: string; sourceIds: string[] }, now = new Date()) {
  const input = MergeInput.parse(raw);
  if (input.sourceIds.includes(input.targetId)) throw new BadRequestError("A ticket can't be merged into itself.");
  return mutate(actor, async (tx) => {
    const target = await loadForUpdate(tx, actor, input.targetId, "ticket.update");
    if (FINAL.includes(target.status)) throw new ConflictError("Merge into an open ticket.");
    const targetKey = ticketKey(target);
    const keys: string[] = [];
    for (const id of input.sourceIds) {
      const s = await loadForUpdate(tx, actor, id, "ticket.update");
      if (FINAL.includes(s.status)) throw new ConflictError(`${ticketKey(s)} is already closed.`);
      await tx.ticket.update({
        where: { id: s.id },
        data: {
          status: "CLOSED",
          mergedIntoId: target.id,
          resolutionCode: "Duplicate",
          resolutionNotes: `Merged into ${targetKey}.`,
          closedAt: now,
          pendingReason: null,
        },
      });
      await cancelClocks(tx, s.id, now, `merged into ${targetKey}`);
      await tx.ticketLink.create({
        data: { fromTicketId: s.id, toTicketId: target.id, kind: "DUPLICATE_OF", createdById: actor.userId },
      });
      const people = [s.requesterId, s.onBehalfOfId, ...s.participants.map((p) => p.userId)].filter(
        (u): u is string => !!u && u !== target.requesterId && u !== target.onBehalfOfId,
      );
      const existing = new Set(
        (await tx.ticketParticipant.findMany({ where: { ticketId: target.id }, select: { userId: true } })).map(
          (p) => p.userId,
        ),
      );
      for (const userId of new Set(people)) {
        if (!existing.has(userId))
          await tx.ticketParticipant.create({ data: { ticketId: target.id, userId, role: "CC" } });
      }
      await notify(tx, {
        userIds: [s.requesterId, s.onBehalfOfId],
        actorId: actor.userId,
        event: "ticket.merged",
        title: `${ticketKey(s)} was merged into ${targetKey}; follow it there`,
        link: link(target),
        ticketId: target.id,
      });
      keys.push(ticketKey(s));
    }
    await tx.ticketComment.create({
      data: {
        ticketId: target.id,
        authorId: actor.userId,
        visibility: "INTERNAL",
        channel: "PORTAL",
        isSystem: true,
        bodyHtml: `<p>Merged ${keys.join(", ")} into this ticket.</p>`,
        bodyText: `Merged ${keys.join(", ")} into this ticket.`,
      },
    });
    await audit(tx, {
      action: "ticket.merge",
      entityType: "ticket",
      entityId: target.id,
      summary: `Merged ${keys.join(", ")} into ${targetKey}`,
      after: { sourceIds: input.sourceIds },
    });
    return { merged: keys };
  });
}

/** A reply that's really a different problem becomes its own ticket. */
export async function splitComment(actor: Actor, raw: { commentId: string; title: string }) {
  const input = SplitInput.parse(raw);
  const c = await db.ticketComment.findUnique({
    where: { id: input.commentId },
    include: { ticket: { include: ACCESS_INCLUDE } },
  });
  if (!c || c.ticket.deletedAt) throw new NotFoundError("Comment not found.");
  if (!can(actor, "ticket.update", accessOf(c.ticket))) throw new ForbiddenError();
  if (c.splitToTicketId) throw new ConflictError("That reply was already split off.");
  const created = await createTicket(
    actor,
    {
      type: c.ticket.type as "INCIDENT" | "SERVICE_REQUEST",
      title: input.title,
      descriptionHtml: c.bodyHtml,
      urgency: c.ticket.urgency,
      requesterId: c.authorId ?? c.ticket.requesterId,
      siteId: c.ticket.siteId,
    },
    { relatedTo: c.ticket.id },
  );
  await mutate(actor, async (tx) => {
    await tx.ticketComment.update({ where: { id: c.id }, data: { splitToTicketId: created.id } });
    await audit(tx, {
      action: "ticket.split",
      entityType: "ticket",
      entityId: c.ticketId,
      summary: `Split a reply on ${ticketKey(c.ticket)} into ${created.key}`,
    });
  });
  return created;
}

// ─────────────────────────────────────────────── Time, rating, deletion

export async function addTimeEntry(
  actor: Actor,
  raw: { ticketId: string; minutes: number; note?: string | null; workedOn: string },
) {
  const input = TimeEntryInput.parse(raw);
  return mutate(actor, async (tx) => {
    const t = await loadForUpdate(tx, actor, input.ticketId, "ticket.update");
    const e = await tx.timeEntry.create({
      data: {
        ticketId: t.id,
        userId: actor.userId,
        minutes: input.minutes,
        note: input.note ?? null,
        workedOn: new Date(`${input.workedOn}T00:00:00Z`),
      },
    });
    await audit(tx, {
      action: "ticket.time",
      entityType: "ticket",
      entityId: t.id,
      summary: `${input.minutes} min on ${ticketKey(t)}`,
      after: { entryId: e.id },
    });
    return e;
  });
}

export async function deleteTimeEntry(actor: Actor, id: string) {
  return mutate(actor, async (tx) => {
    const e = await tx.timeEntry.findUnique({ where: { id } });
    if (!e) throw new NotFoundError();
    if (e.userId !== actor.userId && !can(actor, "servicedesk.configure")) throw new ForbiddenError();
    await tx.timeEntry.delete({ where: { id } });
    await audit(tx, {
      action: "ticket.time.delete",
      entityType: "ticket",
      entityId: e.ticketId,
      summary: `Removed ${e.minutes} min`,
    });
  });
}

/** CSAT (1 to 5) from the requester, once the work is done; can be changed for a week. */
export async function rateTicket(
  actor: Actor,
  raw: { ticketId: string; score: number; comment?: string | null },
  now = new Date(),
) {
  const input = RateInput.parse(raw);
  return mutate(actor, async (tx) => {
    const t = await loadForUpdate(tx, actor, input.ticketId, "ticket.rate");
    if (!DONE.includes(t.status) && t.status !== "CLOSED")
      throw new ConflictError("You can rate it once it's resolved.");
    if (t.csatAt && now.getTime() - t.csatAt.getTime() > 7 * 86_400_000)
      throw new ConflictError("This ticket was rated more than a week ago.");
    await tx.ticket.update({
      where: { id: t.id },
      data: { csatScore: input.score, csatComment: input.comment ?? null, csatAt: now },
    });
    await audit(tx, {
      action: "ticket.rate",
      entityType: "ticket",
      entityId: t.id,
      summary: `${ticketKey(t)} rated ${input.score}/5`,
      after: { score: input.score },
    });
    queueTeamsTicketCard(t.id); // Phase 4: its cards in Teams chats
  });
}

/**
 * "It's fixed" (the Teams ticket card): the requester confirms a resolved ticket, which closes it
 * now instead of after the auto-close days. "Still not working" is a reply, which reopens it.
 */
export async function confirmFixed(actor: Actor, raw: { ticketId: string }, now = new Date()) {
  const { ticketId } = z.object({ ticketId: z.uuid() }).parse(raw);
  return mutate(actor, async (tx) => {
    const t = await loadForUpdate(tx, actor, ticketId, "ticket.confirm");
    if (t.status === "CLOSED") {
      unchanged();
      return { status: t.status };
    }
    if (!DONE.includes(t.status)) throw new ConflictError("IT hasn't marked it fixed yet.");
    await applyStatus(tx, actor, t, { status: "CLOSED" }, now, { reason: "the requester confirmed it's fixed" });
    return { status: "CLOSED" as const };
  });
}

// ─────────────────────────────────────────────── Auto-close (worker)

/**
 * Resolved and fulfilled tickets close after N business days (setting; spec: 3) without a reply.
 * Business days on the first working-hours calendar (Business hours).
 */
export async function autoCloseResolved(now = new Date()): Promise<number> {
  const days = await getSetting("tickets.autoCloseBusinessDays");
  const cal = await db.calendar.findFirst({
    where: { is24x7: false },
    orderBy: { createdAt: "asc" },
    include: { hours: true, holidays: true },
  });
  const schedule = cal
    ? scheduleFor({
        timezone: cal.timezone,
        is24x7: false,
        hours: cal.hours,
        holidays: cal.holidays.map((h) => day(h.date)),
      })
    : scheduleFor({ timezone: "America/New_York", is24x7: true, hours: [], holidays: [] });
  const dayMinutes = cal ? calendarDayMinutes(cal) : 1440;
  const candidates = await db.ticket.findMany({
    where: { status: { in: [...DONE] }, resolvedAt: { not: null }, deletedAt: null },
    select: { id: true, resolvedAt: true },
  });
  let closed = 0;
  for (const c of candidates) {
    if (addBusinessMinutes(schedule, c.resolvedAt!, days * dayMinutes) > now) continue;
    try {
      await mutate(systemActor(), async (tx) => {
        const t = await tx.ticket.findUniqueOrThrow({ where: { id: c.id } });
        if (!DONE.includes(t.status)) return;
        await applyStatus(tx, systemActor(), t, { status: "CLOSED" }, now, {
          reason: `no reply in ${days} business days`,
        });
      });
      closed++;
    } catch (err) {
      logger.error({ err, ticketId: c.id }, "auto-close failed");
    }
  }
  return closed;
}
