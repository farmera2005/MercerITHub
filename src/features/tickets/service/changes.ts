import "server-only";
import type { z } from "zod";
import type { Approval, ChangeDetails, Prisma, Ticket } from "@/generated/prisma/client";
import type { ChangeType, TicketStatus } from "@/generated/prisma/enums";
import { BUSINESS_TZ, formatDateTime } from "@/lib/format";
import type { Actor } from "@/server/actor";
import { audit, changedFields } from "@/server/audit";
import { assertCan, can } from "@/server/authz";
import type { ApprovalAccess } from "@/server/authz/approvals";
import { db, type Tx } from "@/server/db";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@/server/errors";
import { mutate, unchanged } from "@/server/mutate";
import { getSetting } from "@/server/settings";
import {
  approvalsNeeded,
  CHANGE_TYPE_LABELS,
  fromLocalInput,
  listWords,
  missingForApproval,
  RISK_LABELS,
  scoreRisk,
  type RiskAnswer,
  type RiskResult,
} from "../change-rules";
import { absoluteUrl } from "../email/outgoing";
import { ChangeInput, type ChangeStatusInput, CreateTicketInput, StandardTemplateDefaults } from "../schemas";
import { CHANGE_OUTCOME_BY_STATUS, changeMoves, DONE, FINAL, STATUS_LABELS, ticketKey } from "../state-machines";
import { htmlToText } from "../text";
import { notify } from "./notify";
import { applyStatus, assertAgent, createTicketTx, findTicketId, loadForUpdate } from "./tickets";

/**
 * Changes (PLAN.md §13.1 H–I): the change form, risk, conflicts and blackout windows, the moves
 * that need more than a status (approval, the window, the review), and deciding approvals.
 * Agents (`tickets.work`) raise and work changes; members of the change approval group decide
 * them (decision 48), never their own.
 */

/** The fields of the change form can change only before it goes for approval. */
const EDITABLE: readonly TicketStatus[] = ["DRAFT", "ASSESSMENT"];
/** Changes that hold their window: another change in it, on the same service or site, conflicts. */
const BOOKED: readonly TicketStatus[] = ["AWAITING_APPROVAL", "SCHEDULED", "IMPLEMENTING"];

const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const paragraphs = (s: string) =>
  s
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
const OUTCOME_LABELS = { SUCCESSFUL: "Successful", FAILED: "Failed", BACKED_OUT: "Backed out" } as const;
const link = (t: Pick<Ticket, "type" | "number">) => `/tickets/${ticketKey(t)}`;
const describeWindow = (start: Date | null, end: Date | null) =>
  start && end ? `${formatDateTime(start)} to ${formatDateTime(end)}` : "no window yet";

// ─────────────────────────────────────────────── Conflicts

export interface ChangeConflict {
  kind: "change" | "blackout";
  /** A blocking blackout window stops a Normal or Standard change being scheduled in it. */
  blocking: boolean;
  title: string;
  /** Another change's key. */
  key?: string;
  start: Date;
  end: Date;
  /** "same service: Payroll", "every service" */
  detail: string;
}

export interface ConflictQuery {
  id?: string;
  changeType: ChangeType;
  start: Date | null;
  end: Date | null;
  serviceIds: string[];
  siteIds: string[];
}

/**
 * What a change's window runs into (proposal I): blackout windows over it (for its services, or
 * all services), and other changes holding an overlapping window on one of its services or sites.
 */
export async function findConflicts(client: Tx | typeof db, c: ConflictQuery): Promise<ChangeConflict[]> {
  if (!c.start || !c.end) return [];
  const out: ChangeConflict[] = [];
  const blackouts = await client.blackoutWindow.findMany({
    where: { startsAt: { lt: c.end }, endsAt: { gt: c.start } },
    include: { services: { include: { service: { select: { name: true } } } } },
    orderBy: { startsAt: "asc" },
  });
  for (const b of blackouts) {
    const covered = b.services.filter((s) => c.serviceIds.includes(s.serviceId));
    if (b.services.length && !covered.length) continue;
    out.push({
      kind: "blackout",
      blocking: b.blocking && c.changeType !== "EMERGENCY",
      title: b.name,
      start: b.startsAt,
      end: b.endsAt,
      detail: b.services.length ? `covers ${listWords(covered.map((s) => s.service.name))}` : "covers every service",
    });
  }
  if (c.serviceIds.length || c.siteIds.length) {
    const others = await client.ticket.findMany({
      where: {
        type: "CHANGE",
        deletedAt: null,
        status: { in: [...BOOKED] },
        ...(c.id ? { id: { not: c.id } } : {}),
        changeDetails: {
          plannedStart: { lt: c.end },
          plannedEnd: { gt: c.start },
          OR: [
            { services: { some: { serviceId: { in: c.serviceIds } } } },
            { sites: { some: { siteId: { in: c.siteIds } } } },
          ],
        },
      },
      include: {
        changeDetails: {
          include: {
            services: { include: { service: { select: { name: true } } } },
            sites: { include: { site: { select: { name: true } } } },
          },
        },
      },
      orderBy: { number: "asc" },
    });
    for (const o of others) {
      const d = o.changeDetails!;
      const services = d.services.filter((s) => c.serviceIds.includes(s.serviceId)).map((s) => s.service.name);
      const sites = d.sites.filter((s) => c.siteIds.includes(s.siteId)).map((s) => s.site.name);
      out.push({
        kind: "change",
        blocking: false,
        key: ticketKey(o),
        title: o.title,
        start: d.plannedStart!,
        end: d.plannedEnd!,
        detail: [
          services.length ? `same ${services.length === 1 ? "service" : "services"}: ${listWords(services)}` : "",
          sites.length ? `same ${sites.length === 1 ? "site" : "sites"}: ${listWords(sites)}` : "",
        ]
          .filter(Boolean)
          .join("; "),
      });
    }
  }
  return out;
}

type DetailsWithScope = ChangeDetails & { services: { serviceId: string }[]; sites: { siteId: string }[] };

const conflictQuery = (t: Pick<Ticket, "id">, d: DetailsWithScope): ConflictQuery => ({
  id: t.id,
  changeType: d.changeType,
  start: d.plannedStart,
  end: d.plannedEnd,
  serviceIds: d.services.map((s) => s.serviceId),
  siteIds: d.sites.map((s) => s.siteId),
});

/** Stops a Normal or Standard change from being scheduled in a blocking blackout window. */
async function assertNotBlocked(tx: Tx, t: Pick<Ticket, "id">, d: DetailsWithScope) {
  const blocking = (await findConflicts(tx, conflictQuery(t, d))).filter((c) => c.blocking);
  if (blocking.length) {
    throw new ConflictError(
      `The window falls in the blackout window ${listWords(blocking.map((b) => `"${b.title}"`))}, which no ${CHANGE_TYPE_LABELS[d.changeType]} change may be scheduled in. Move the window.`,
    );
  }
}

// ─────────────────────────────────────────────── The change form

async function assertRefs(tx: Tx, serviceIds: string[], siteIds: string[]) {
  if (serviceIds.length && (await tx.service.count({ where: { id: { in: serviceIds } } })) !== serviceIds.length)
    throw new BadRequestError("One of the services isn't there any more.");
  if (siteIds.length && (await tx.site.count({ where: { id: { in: siteIds } } })) !== siteIds.length)
    throw new BadRequestError("One of the sites isn't there any more.");
}

/** Creates a change (no id) or saves the form of one in Draft or Assessment. */
export async function saveChange(actor: Actor, raw: ChangeInput) {
  assertCan(actor, "tickets.work");
  const input = ChangeInput.parse(raw);
  const start = input.plannedStart ? fromLocalInput(input.plannedStart, BUSINESS_TZ) : null;
  const end = input.plannedEnd ? fromLocalInput(input.plannedEnd, BUSINESS_TZ) : null;
  if (!!start !== !!end) throw new BadRequestError("Give the window a start and an end.");
  if (start && end && end <= start) throw new BadRequestError("The window has to end after it starts.");
  const serviceIds = [...new Set(input.serviceIds)];
  const siteIds = [...new Set(input.siteIds)];

  let template: { id: string; defaults: StandardTemplateDefaults } | null = null;
  if (input.changeType === "STANDARD") {
    if (!input.templateId) throw new BadRequestError("Pick the Standard change it's made from.");
    const row = await db.standardChangeTemplate.findUnique({ where: { id: input.templateId } });
    if (!row?.isActive) throw new BadRequestError("That Standard change isn't in use any more.");
    template = { id: row.id, defaults: StandardTemplateDefaults.parse(row.defaults ?? {}) };
  }
  // A Standard change was assessed once, when its template was approved: Low risk, no questions.
  const risk: RiskResult =
    input.changeType === "STANDARD"
      ? { answers: [], score: null, level: "LOW", missing: 0 }
      : scoreRisk(await getSetting("changes.riskQuestions"), input.riskAnswers);
  const details = {
    changeType: input.changeType,
    standardTemplateId: template?.id ?? null,
    reason: input.reason,
    riskAnswers: risk.answers as unknown as Prisma.InputJsonValue,
    riskScore: risk.score,
    riskLevel: risk.level,
    impactDescription: input.impact || null,
    implementationPlan: input.implementationPlan || null,
    testPlan: input.testPlan || null,
    backoutPlan: input.backoutPlan || null,
    plannedStart: start,
    plannedEnd: end,
    pirRequired: input.changeType === "EMERGENCY",
  };
  const descriptionHtml = paragraphs(input.reason);
  const siteId = siteIds.length === 1 ? siteIds[0]! : null;

  const saved = await mutate(actor, async (tx) => {
    await assertRefs(tx, serviceIds, siteIds);
    if (!input.id) {
      const c = await createTicketTx(tx, actor, {
        ...CreateTicketInput.parse({
          title: input.title,
          descriptionHtml,
          requesterId: actor.userId,
          assigneeId: input.assigneeId ?? actor.userId,
          assignmentGroupId: input.assignmentGroupId,
          serviceId: serviceIds[0] ?? null,
          siteId,
        }),
        type: "CHANGE",
      });
      // A change across several sites (or none) belongs to no one site.
      if (!siteId) await tx.ticket.update({ where: { id: c.id }, data: { siteId: null, divisionId: null } });
      await tx.changeDetails.create({
        data: {
          ticketId: c.id,
          ...details,
          services: { create: serviceIds.map((serviceId) => ({ serviceId })) },
          sites: { create: siteIds.map((id) => ({ siteId: id })) },
        },
      });
      let order = 0;
      for (const title of template?.defaults.tasks ?? []) {
        await tx.ticketTask.create({ data: { ticketId: c.id, title, sortOrder: order++ } });
      }
      return { id: c.id, key: c.key, created: true };
    }

    const t = await loadForUpdate(tx, actor, input.id, "ticket.update");
    if (t.type !== "CHANGE") throw new BadRequestError("That isn't a change.");
    if (!EDITABLE.includes(t.status)) {
      throw new ConflictError(
        t.status === "AWAITING_APPROVAL" || t.status === "SCHEDULED"
          ? "Send it back to Assessment to change it (it'll need approving again)."
          : `A change that's ${STATUS_LABELS[t.status].toLowerCase()} can't be edited.`,
      );
    }
    await assertAgent(tx, input.assigneeId);
    const d = await tx.changeDetails.findUniqueOrThrow({
      where: { ticketId: t.id },
      include: { services: true, sites: true },
    });
    const snapshot = (x: {
      title: string;
      assigneeId: string | null;
      assignmentGroupId: string | null;
      services: string[];
      sites: string[];
      d: typeof details;
    }) => ({
      title: x.title,
      assigneeId: x.assigneeId,
      assignmentGroupId: x.assignmentGroupId,
      services: [...x.services].sort().join(","),
      sites: [...x.sites].sort().join(","),
      changeType: x.d.changeType,
      template: x.d.standardTemplateId,
      reason: x.d.reason,
      // jsonb reorders keys, so compare what was answered, not the JSON.
      risk: ((x.d.riskAnswers ?? []) as unknown as RiskAnswer[]).map((a) => `${a.id}=${a.index}`).join(","),
      impact: x.d.impactDescription,
      implementationPlan: x.d.implementationPlan,
      testPlan: x.d.testPlan,
      backoutPlan: x.d.backoutPlan,
      plannedStart: x.d.plannedStart?.toISOString() ?? null,
      plannedEnd: x.d.plannedEnd?.toISOString() ?? null,
    });
    const before = snapshot({
      title: t.title,
      assigneeId: t.assigneeId,
      assignmentGroupId: t.assignmentGroupId,
      services: d.services.map((s) => s.serviceId),
      sites: d.sites.map((s) => s.siteId),
      d: { ...d, riskAnswers: (d.riskAnswers ?? []) as Prisma.InputJsonValue },
    });
    const after = snapshot({
      title: input.title,
      assigneeId: input.assigneeId ?? t.assigneeId,
      assignmentGroupId: input.assignmentGroupId,
      services: serviceIds,
      sites: siteIds,
      d: details,
    });
    const diff = changedFields(before, after);
    const key = ticketKey(t);
    if (!Object.keys(diff.after).length) {
      unchanged();
      return { id: t.id, key, created: false };
    }
    await tx.ticket.update({
      where: { id: t.id },
      data: {
        title: input.title,
        descriptionHtml,
        descriptionText: htmlToText(descriptionHtml),
        assigneeId: input.assigneeId ?? t.assigneeId,
        assignmentGroupId: input.assignmentGroupId,
        serviceId: serviceIds[0] ?? null,
        siteId,
      },
    });
    await tx.changeDetails.update({ where: { ticketId: t.id }, data: details });
    await tx.changeAffectedService.deleteMany({ where: { changeId: t.id } });
    await tx.changeAffectedService.createMany({ data: serviceIds.map((serviceId) => ({ changeId: t.id, serviceId })) });
    await tx.changeAffectedSite.deleteMany({ where: { changeId: t.id } });
    await tx.changeAffectedSite.createMany({ data: siteIds.map((id) => ({ changeId: t.id, siteId: id })) });
    await audit(tx, {
      action: "change.update",
      entityType: "ticket",
      entityId: t.id,
      summary: `${key}: ${Object.keys(diff.after).join(", ")} updated`,
      before: diff.before,
      after: diff.after,
    });
    return { id: t.id, key, created: false };
  });
  const conflicts = await findConflicts(db, {
    id: saved.id,
    changeType: input.changeType,
    start,
    end,
    serviceIds,
    siteIds,
  });
  return { ...saved, url: `/tickets/${saved.key}`, conflicts };
}

// ─────────────────────────────────────────────── Moves

type StatusInput = z.output<typeof ChangeStatusInput>;

function whyNot(changeType: ChangeType, from: TicketStatus, to: TicketStatus, review: boolean): string {
  if (from === "AWAITING_APPROVAL" && to === "SCHEDULED") return "The approval group's approval moves it to Scheduled.";
  if (to === "REJECTED") return "The approval group rejects a change, on the approval page.";
  if (to === "AWAITING_APPROVAL" && changeType === "STANDARD")
    return "A Standard change is pre-approved: schedule it instead.";
  if (to === "SCHEDULED" && changeType !== "STANDARD") return "It needs approving first: send it for approval.";
  if (from === "IMPLEMENTING" && review) return "It needs a review first: move it to Review.";
  return `A change can't go from ${STATUS_LABELS[from].toLowerCase()} to ${STATUS_LABELS[to].toLowerCase()}.`;
}

/** The raiser and the implementer, told when their change moves (not by their own hand). */
async function tellOwners(tx: Tx, actor: Actor, t: Ticket, event: string, title: string, body?: string) {
  await notify(tx, {
    userIds: [t.requesterId, t.assigneeId],
    actorId: actor.userId,
    event,
    title,
    body,
    link: link(t),
    ticketId: t.id,
  });
}

/**
 * A change's status move (from changeStatus, inside its transaction). Checks the moves its type
 * allows, sends it for approval, holds the window against blackout windows, records when it
 * started and ended, and how it went.
 */
export async function moveChangeTx(tx: Tx, actor: Actor, t: Ticket, input: StatusInput, now: Date) {
  const d = await tx.changeDetails.findUniqueOrThrow({
    where: { ticketId: t.id },
    include: { services: true, sites: true },
  });
  const from = t.status;
  const to = input.status;
  const key = ticketKey(t);
  if (from === to) {
    unchanged();
    return { id: t.id, status: to };
  }
  if (!changeMoves(d.changeType, from, { reviewRequired: d.pirRequired }).includes(to))
    throw new ConflictError(whyNot(d.changeType, from, to, d.pirRequired || d.changeType === "EMERGENCY"));
  const notes = input.resolutionNotes?.trim() || null;

  if (to === "AWAITING_APPROVAL") return submitForApproval(tx, actor, t, d, now);

  if (to === "SCHEDULED") {
    // A Standard change: pre-approved, it goes straight onto the calendar.
    const missing = missingForApproval(d);
    if (missing.length) throw new BadRequestError(`Before it's scheduled, it needs ${listWords(missing)}.`);
    await assertNotBlocked(tx, t, d);
    await applyStatus(tx, actor, t, { status: to }, now, { reason: "Standard change, pre-approved" });
    await tellOwners(
      tx,
      actor,
      t,
      "change.moved",
      `${key} is scheduled: ${t.title}`,
      describeWindow(d.plannedStart, d.plannedEnd),
    );
    return { id: t.id, status: to };
  }

  if (to === "ASSESSMENT" && from === "AWAITING_APPROVAL") {
    await tx.approval.updateMany({ where: { ticketId: t.id, status: "PENDING" }, data: { status: "CANCELLED" } });
  }
  if ((to === "FAILED" || to === "BACKED_OUT") && !notes) throw new BadRequestError("Say what went wrong.");
  if (from === "REVIEW" && FINAL.includes(to) && !notes)
    throw new BadRequestError("Write up the review first: what happened, and what we'd do differently.");

  const reason =
    to === "ASSESSMENT" && from === "AWAITING_APPROVAL"
      ? "withdrawn from approval"
      : to === "ASSESSMENT" && from === "SCHEDULED"
        ? "back to assessment: it needs approving again"
        : undefined;
  await applyStatus(
    tx,
    actor,
    t,
    { status: to, resolutionNotes: to === "CANCELLED" ? (notes ?? undefined) : undefined },
    now,
    { reason },
  );

  const outcome = CHANGE_OUTCOME_BY_STATUS[to as keyof typeof CHANGE_OUTCOME_BY_STATUS];
  if (to === "IMPLEMENTING") {
    await tx.changeDetails.update({ where: { ticketId: t.id }, data: { actualStart: d.actualStart ?? now } });
  } else if (to === "REVIEW") {
    await tx.changeDetails.update({ where: { ticketId: t.id }, data: { actualEnd: d.actualEnd ?? now } });
  } else if (outcome) {
    await tx.changeDetails.update({
      where: { ticketId: t.id },
      data: {
        outcome,
        actualEnd: d.actualEnd ?? now,
        ...(from === "REVIEW" ? { pirNotes: notes, pirCompletedAt: now } : {}),
      },
    });
    await tx.ticket.update({
      where: { id: t.id },
      data: {
        resolutionCode: OUTCOME_LABELS[outcome],
        resolutionNotes: notes,
        resolvedAt: now,
        resolvedById: actor.userId,
      },
    });
    await tellWaitingIncidents(tx, actor, t, to);
  }
  await tellOwners(
    tx,
    actor,
    t,
    "change.moved",
    `${key} is ${STATUS_LABELS[to].toLowerCase()}: ${t.title}`,
    notes ?? undefined,
  );
  return { id: t.id, status: to };
}

async function submitForApproval(tx: Tx, actor: Actor, t: Ticket, d: DetailsWithScope, now: Date) {
  const missing = missingForApproval(d);
  if (missing.length) throw new BadRequestError(`Before it goes for approval, it needs ${listWords(missing)}.`);
  const groupId = await getSetting("changes.approvalGroupId");
  const group = groupId
    ? await tx.group.findUnique({ where: { id: groupId }, include: { members: { select: { userId: true } } } })
    : null;
  if (!group?.isActive)
    throw new ConflictError(
      "Nobody approves changes yet: an Admin picks the change approval group in Admin → Changes.",
    );
  await assertNotBlocked(tx, t, d);
  const n = approvalsNeeded(d.changeType, d.riskLevel);
  const eligible = group.members.map((m) => m.userId).filter((u) => u !== t.requesterId && u !== t.assigneeId);
  if (eligible.length < n) {
    throw new ConflictError(
      n === 2
        ? `A High-risk change needs two people in ${group.name} who didn't raise or implement it, and there aren't two.`
        : `Everyone in ${group.name} raised or implements this change: someone else has to approve it.`,
    );
  }
  // Each time it goes for approval is a new round (a step), so earlier decisions stay on record.
  const round = ((await tx.approval.aggregate({ where: { ticketId: t.id }, _max: { step: true } }))._max.step ?? 0) + 1;
  const rows: Approval[] = [];
  for (let i = 0; i < n; i++) {
    rows.push(await tx.approval.create({ data: { ticketId: t.id, step: round, source: "GROUP", groupId: group.id } }));
  }
  await applyStatus(tx, actor, t, { status: "AWAITING_APPROVAL" }, now, {
    reason: n === 2 ? "sent for approval: High risk, two approvals" : "sent for approval",
  });
  const key = ticketKey(t);
  const decide = await absoluteUrl(`/approvals/${rows[0]!.id}?via=email`);
  await notify(tx, {
    userIds: eligible,
    actorId: actor.userId,
    event: "approval.needed",
    title: `Approval needed: ${key} ${t.title}`,
    link: `/approvals/${rows[0]!.id}`,
    ticketId: t.id,
    approvalId: rows[0]!.id,
    email: {
      intro: `This ${CHANGE_TYPE_LABELS[d.changeType]} change needs ${n === 2 ? "two approvals (High risk)" : "approving"}:`,
      html: summaryHtml(d),
      buttons: decide ? [{ label: "Review and decide", href: decide }] : [],
      standalone: true,
    },
  });
  return { id: t.id, status: "AWAITING_APPROVAL" as const };
}

/** The approval email's summary of a change. */
function summaryHtml(d: ChangeDetails): string {
  const row = (label: string, value: string | null) =>
    value ? `<p><strong>${label}:</strong> ${escapeHtml(value).replace(/\n/g, "<br>")}</p>` : "";
  return [
    row("Why", d.reason),
    row(
      "Risk",
      d.riskLevel ? `${RISK_LABELS[d.riskLevel]}${d.riskScore !== null ? ` (score ${d.riskScore})` : ""}` : null,
    ),
    row("Window", describeWindow(d.plannedStart, d.plannedEnd)),
    row("Impact", d.impactDescription),
    row("Backout plan", d.backoutPlan),
  ].join("");
}

/** A change ended: the agents of the open incidents linked to it (those waiting on it) are told. */
async function tellWaitingIncidents(tx: Tx, actor: Actor, change: Ticket, to: TicketStatus) {
  const incidents = await waitingIncidents(tx, change.id);
  const key = ticketKey(change);
  for (const inc of incidents) {
    const members = inc.assigneeId
      ? []
      : inc.assignmentGroupId
        ? (await tx.groupMember.findMany({ where: { groupId: inc.assignmentGroupId } })).map((m) => m.userId)
        : [];
    await notify(tx, {
      userIds: [inc.assigneeId, ...members],
      actorId: actor.userId,
      event: "change.finished",
      title: `${key} is ${STATUS_LABELS[to].toLowerCase()}: ${ticketKey(inc)} was waiting on it`,
      body: change.title,
      link: link(inc),
      ticketId: inc.id,
    });
  }
}

/** Open incidents linked to a change (either way round). */
export async function waitingIncidents(client: Tx | typeof db, changeId: string) {
  return client.ticket.findMany({
    where: {
      type: "INCIDENT",
      deletedAt: null,
      status: { notIn: [...DONE, ...FINAL] },
      OR: [{ linksOut: { some: { toTicketId: changeId } } }, { linksIn: { some: { fromTicketId: changeId } } }],
    },
    orderBy: { number: "asc" },
  });
}

/**
 * An incident put on Pending, waiting on a change: linked to it (if it isn't already), so its agent
 * is told when the change ends.
 */
export async function linkPendingChangeTx(tx: Tx, actor: Actor, incident: Ticket, changeRef: string) {
  const id = await findTicketId(tx, changeRef);
  const change = id ? await tx.ticket.findFirst({ where: { id, deletedAt: null } }) : null;
  if (!change || change.type !== "CHANGE") throw new BadRequestError(`There's no change ${changeRef}.`);
  const linked = await tx.ticketLink.count({
    where: {
      OR: [
        { fromTicketId: incident.id, toTicketId: change.id },
        { fromTicketId: change.id, toTicketId: incident.id },
      ],
    },
  });
  if (linked) return;
  await tx.ticketLink.create({
    data: { fromTicketId: incident.id, toTicketId: change.id, kind: "RELATED", createdById: actor.userId },
  });
  await audit(tx, {
    action: "ticket.link",
    entityType: "ticket",
    entityId: incident.id,
    summary: `${ticketKey(incident)} waiting on ${ticketKey(change)}`,
  });
}

// ─────────────────────────────────────────────── Approving

/**
 * Who may decide one of a change's approvals: any member of the group, except whoever raised or
 * implements it, and (for a High-risk change's second approval) whoever approved the first.
 */
export async function changeApprovalAccess(
  client: Tx | typeof db,
  a: Pick<Approval, "ticketId" | "step" | "approverId" | "groupId">,
  t: Pick<Ticket, "requesterId" | "assigneeId">,
): Promise<ApprovalAccess> {
  const approved = await client.approval.findMany({
    where: { ticketId: a.ticketId, step: a.step, status: "APPROVED" },
    select: { decidedById: true },
  });
  return {
    type: "APPROVAL",
    approverId: a.approverId,
    groupId: a.groupId,
    excludedIds: [t.requesterId, t.assigneeId, ...approved.map((x) => x.decidedById)],
  };
}

/**
 * The approval of a change someone opened: itself while it's open, or the open one beside it (a
 * High-risk change's two approvals share one link, in the email and in Teams).
 */
export async function openApprovalOf(client: Tx | typeof db, a: Approval): Promise<Approval | null> {
  if (a.status === "PENDING") return a;
  if (a.status !== "APPROVED") return null;
  return client.approval.findFirst({
    where: { ticketId: a.ticketId, step: a.step, status: "PENDING" },
    orderBy: { createdAt: "asc" },
  });
}

export interface ChangeDecision {
  decision: "APPROVED" | "REJECTED";
  comment?: string | null;
  via: "PORTAL" | "EMAIL" | "TEAMS";
}

/** Decides one of a change's approvals (decideApproval sends changes here, in its transaction). */
export async function decideChangeTx(
  tx: Tx,
  actor: Actor,
  opened: Approval & { ticket: Ticket },
  input: ChangeDecision,
  now: Date,
) {
  const t = opened.ticket;
  const key = ticketKey(t);
  const a = await openApprovalOf(tx, opened);
  if (!a) throw new ConflictError(`This was already ${opened.status.toLowerCase()}.`);
  if (t.status !== "AWAITING_APPROVAL") throw new ConflictError("This change isn't waiting for approval any more.");
  const access = await changeApprovalAccess(tx, a, t);
  if (!can(actor, "approval.decide", access)) {
    if (actor.userId === t.requesterId || actor.userId === t.assigneeId)
      throw new ForbiddenError("You can't decide a change you raised or implement.");
    if (access.excludedIds?.includes(actor.userId))
      throw new ForbiddenError("You've approved it already: it needs someone else too.");
    throw new ForbiddenError("This approval is for someone else.");
  }
  await tx.approval.update({
    where: { id: a.id },
    data: {
      status: input.decision,
      decidedById: actor.userId,
      decidedAt: now,
      decidedVia: input.via,
      comment: input.comment ?? null,
    },
  });
  const round = await tx.approval.findMany({ where: { ticketId: t.id, step: a.step } });
  const approved = round.filter((r) => r.status === "APPROVED");
  await audit(tx, {
    action: input.decision === "APPROVED" ? "approval.approve" : "approval.reject",
    entityType: "ticket",
    entityId: t.id,
    summary: `${key} ${input.decision === "APPROVED" ? "approved" : "rejected"} by ${actor.displayName}${
      round.length > 1 && input.decision === "APPROVED" ? ` (${approved.length} of ${round.length})` : ""
    } via ${input.via.toLowerCase()}`,
    after: { approvalId: a.id, comment: input.comment ?? null, via: input.via },
  });

  if (input.decision === "REJECTED") {
    await applyStatus(tx, actor, t, { status: "REJECTED", resolutionNotes: input.comment ?? undefined }, now, {
      reason: `rejected by ${actor.displayName}`,
    });
    await tellOwners(tx, actor, t, "change.rejected", `${key} was rejected: ${t.title}`, input.comment ?? undefined);
    return { status: "REJECTED" as const };
  }
  if (round.some((r) => r.status === "PENDING")) return { status: "AWAITING_APPROVAL" as const };

  const d = await tx.changeDetails.findUniqueOrThrow({
    where: { ticketId: t.id },
    include: { services: true, sites: true },
  });
  await assertNotBlocked(tx, t, d);
  const names = await tx.user.findMany({
    where: { id: { in: approved.map((r) => r.decidedById!).filter(Boolean) } },
    select: { name: true },
  });
  await applyStatus(tx, actor, t, { status: "SCHEDULED" }, now, {
    reason: `approved by ${listWords(names.map((n) => n.name))}`,
  });
  await tellOwners(
    tx,
    actor,
    t,
    "change.approved",
    `${key} was approved and is scheduled: ${t.title}`,
    describeWindow(d.plannedStart, d.plannedEnd),
  );
  return { status: "SCHEDULED" as const };
}

// ─────────────────────────────────────────────── Reading

/** A change's details for its ticket page and the approval page. */
export async function getChangeView(client: Tx | typeof db, ticketId: string) {
  const d = await client.changeDetails.findUnique({
    where: { ticketId },
    include: {
      services: { include: { service: { select: { id: true, name: true } } } },
      sites: { include: { site: { select: { id: true, name: true } } } },
      standardTemplate: { select: { id: true, name: true } },
      ticket: { select: { id: true, status: true } },
    },
  });
  if (!d) throw new NotFoundError("Change not found.");
  const conflicts = FINAL.includes(d.ticket.status) ? [] : await findConflicts(client, conflictQuery(d.ticket, d));
  const incidents = await waitingIncidents(client, ticketId);
  return {
    changeType: d.changeType,
    template: d.standardTemplate,
    reason: d.reason,
    riskAnswers: Array.isArray(d.riskAnswers)
      ? (d.riskAnswers as Array<{ id: string; question: string; answer: string; index: number; points: number }>)
      : [],
    riskScore: d.riskScore,
    riskLevel: d.riskLevel,
    impact: d.impactDescription,
    implementationPlan: d.implementationPlan,
    testPlan: d.testPlan,
    backoutPlan: d.backoutPlan,
    plannedStart: d.plannedStart,
    plannedEnd: d.plannedEnd,
    actualStart: d.actualStart,
    actualEnd: d.actualEnd,
    outcome: d.outcome,
    pirRequired: d.pirRequired || d.changeType === "EMERGENCY",
    pirNotes: d.pirNotes,
    services: d.services.map((s) => s.service),
    sites: d.sites.map((s) => s.site),
    conflicts,
    incidents: incidents.map((i) => ({
      id: i.id,
      key: ticketKey(i),
      title: i.title,
      status: i.status,
      pendingReason: i.pendingReason,
    })),
    moves: changeMoves(d.changeType, d.ticket.status, { reviewRequired: d.pirRequired }),
    editable: EDITABLE.includes(d.ticket.status),
  };
}
export type ChangeView = Awaited<ReturnType<typeof getChangeView>>;
