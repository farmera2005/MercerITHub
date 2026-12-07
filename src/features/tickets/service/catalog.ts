import "server-only";
import { queueTeamsTicketCard } from "@/features/integrations/teams/ticket-hooks";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import type { DecisionChannel } from "@/generated/prisma/enums";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { db, type Tx } from "@/server/db";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@/server/errors";
import { mutate, unchanged } from "@/server/mutate";
import type { CatalogSeed } from "../catalog/defaults";
import { formSchema, isShown, MANAGER_FIELD_KEY, ShowIf, type FieldDef } from "../catalog/forms";
import { CatalogItemInput } from "../schemas";
import { ticketKey } from "../state-machines";
import { claimAttachments } from "./files";
import { absoluteUrl } from "../email/outgoing";
import { notify } from "./notify";
import { applyStatus, createTicketTx } from "./tickets";

/**
 * The service catalog (PLAN.md §10.2, design D, proposal C): requests from a form, an approval
 * chain resolved to people, and a fulfilment checklist once approved.
 */

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export async function listCatalog(opts: { activeOnly?: boolean } = {}) {
  return db.catalogItem.findMany({
    where: opts.activeOnly ? { isActive: true } : {},
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: { _count: { select: { approvalSteps: true, fields: true, taskTemplates: true, tickets: true } } },
  });
}

export async function getCatalogItem(slugOrId: string) {
  const item = await db.catalogItem.findFirst({
    where: /^[0-9a-f-]{36}$/i.test(slugOrId) ? { id: slugOrId } : { slug: slugOrId },
    include: {
      fields: { orderBy: { sortOrder: "asc" } },
      approvalSteps: {
        orderBy: { step: "asc" },
        include: { user: { select: { id: true, name: true } }, group: { select: { id: true, name: true } } },
      },
      taskTemplates: {
        orderBy: { sortOrder: "asc" },
        include: { assignmentGroup: { select: { id: true, name: true } } },
      },
      defaultGroup: { select: { id: true, name: true, teamLeadId: true } },
      service: { select: { id: true, name: true } },
      category: { select: { id: true, name: true } },
    },
  });
  if (!item) throw new NotFoundError("That catalog item doesn't exist.");
  return item;
}

export type CatalogItemDetail = Awaited<ReturnType<typeof getCatalogItem>>;

export const fieldDefs = (item: CatalogItemDetail): FieldDef[] =>
  item.fields.map((f) => ({
    key: f.key,
    label: f.label,
    type: f.type,
    required: f.required,
    helpText: f.helpText,
    options: (f.options as string[] | null) ?? null,
    showIf: ShowIf.nullable().catch(null).parse(f.showIf),
  }));

// ─────────────────────────────────────────────── Submitting a request

export const SubmitRequestInput = z.object({
  item: z.string().min(1).max(80),
  formData: z.record(z.string(), z.unknown()),
  /** Raised for someone else (e.g. a manager for a new hire). */
  onBehalfOfId: z.uuid().nullish(),
});

/** The answers as a readable list, for the ticket's description and emails. */
async function answersHtml(tx: Tx, fields: FieldDef[], data: Record<string, unknown>) {
  const userIds = fields
    .filter((f) => f.type === "USER" && typeof data[f.key] === "string")
    .map((f) => data[f.key] as string);
  const siteIds = fields
    .filter((f) => f.type === "SITE" && typeof data[f.key] === "string")
    .map((f) => data[f.key] as string);
  const users = new Map(
    (await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })).map((u) => [
      u.id,
      u.name,
    ]),
  );
  const sites = new Map(
    (await tx.site.findMany({ where: { id: { in: siteIds } }, select: { id: true, name: true } })).map((s) => [
      s.id,
      s.name,
    ]),
  );
  const rows: string[] = [];
  for (const f of fields) {
    if (!isShown(f, data) || !(f.key in data) || f.type === "ATTACHMENT") continue;
    const v = data[f.key];
    let text: string;
    if (f.type === "CHECKBOX") text = v ? "Yes" : "No";
    else if (f.type === "USER") text = users.get(v as string) ?? "?";
    else if (f.type === "SITE") text = sites.get(v as string) ?? "?";
    else if (Array.isArray(v)) text = v.join(", ");
    else text = String(v);
    rows.push(`<li><strong>${esc(f.label)}:</strong> ${esc(text).replace(/\n/g, "<br>")}</li>`);
  }
  return rows.length ? `<ul>${rows.join("")}</ul>` : "";
}

/**
 * Who decides a step (design D). MANAGER: the form's manager, else the requester's manager in
 * Entra, else the item group's team lead (Service Desk by default), else anyone in that group.
 */
async function resolveApprover(
  tx: Tx,
  step: { source: "MANAGER" | "NAMED_USER" | "GROUP"; userId: string | null; groupId: string | null },
  ctx: { formData: Record<string, unknown>; requesterManagerId: string | null; defaultGroupId: string | null },
): Promise<{ approverId: string | null; groupId: string | null; how: string }> {
  if (step.source === "NAMED_USER" && step.userId)
    return { approverId: step.userId, groupId: null, how: "named approver" };
  if (step.source === "GROUP" && step.groupId) return { approverId: null, groupId: step.groupId, how: "group" };
  const formManager =
    typeof ctx.formData[MANAGER_FIELD_KEY] === "string" ? (ctx.formData[MANAGER_FIELD_KEY] as string) : null;
  if (formManager) return { approverId: formManager, groupId: null, how: "manager on the form" };
  if (ctx.requesterManagerId) return { approverId: ctx.requesterManagerId, groupId: null, how: "manager in Entra" };
  const group =
    (ctx.defaultGroupId && (await tx.group.findUnique({ where: { id: ctx.defaultGroupId } }))) ||
    (await tx.group.findFirst({ where: { isAssignmentGroup: true, isActive: true }, orderBy: { createdAt: "asc" } }));
  if (group?.teamLeadId)
    return { approverId: group.teamLeadId, groupId: null, how: `no manager: ${group.name}'s team lead` };
  if (group) return { approverId: null, groupId: group.id, how: `no manager: anyone in ${group.name}` };
  throw new ConflictError("Nobody can approve this request: there's no manager and no assignment group.");
}

/** Approved: the checklist from the task templates (each may depend on an answer), then Fulfilling. */
async function startFulfilment(tx: Tx, actor: Actor, ticketId: string, now: Date) {
  const t = await tx.ticket.findUniqueOrThrow({ where: { id: ticketId } });
  const templates = t.catalogItemId
    ? await tx.catalogTaskTemplate.findMany({
        where: { catalogItemId: t.catalogItemId },
        orderBy: { sortOrder: "asc" },
      })
    : [];
  const data = (t.formData ?? {}) as Record<string, unknown>;
  let order = 0;
  for (const tpl of templates) {
    const cond = ShowIf.nullable().catch(null).parse(tpl.condition);
    if (cond && data[cond.field] !== cond.equals) continue;
    await tx.ticketTask.create({
      data: {
        ticketId,
        templateId: tpl.id,
        title: tpl.title,
        description: tpl.description,
        assignmentGroupId: tpl.assignmentGroupId ?? t.assignmentGroupId,
        sortOrder: order++,
      },
    });
  }
  if (t.status !== "APPROVED") await applyStatus(tx, actor, t, { status: "APPROVED" }, now, { reason: "approved" });
  const approved = await tx.ticket.findUniqueOrThrow({ where: { id: ticketId } });
  await applyStatus(tx, actor, approved, { status: "FULFILLING" }, now, {
    reason: `${order} task${order === 1 ? "" : "s"}`,
  });
}

async function notifyCurrentStep(tx: Tx, ticketId: string) {
  const pending = await tx.approval.findMany({ where: { ticketId, status: "PENDING" }, orderBy: { step: "asc" } });
  if (!pending.length) return;
  const step = pending[0]!.step;
  const t = await tx.ticket.findUniqueOrThrow({ where: { id: ticketId } });
  for (const a of pending.filter((p) => p.step === step)) {
    const members = a.groupId
      ? (await tx.groupMember.findMany({ where: { groupId: a.groupId } })).map((m) => m.userId)
      : [];
    // The email's button opens the approval page; deciding is a click there (proposal C).
    const decide = await absoluteUrl(`/approvals/${a.id}?via=email`);
    await notify(tx, {
      userIds: [a.approverId, ...members],
      event: "approval.needed",
      title: `Approval needed: ${ticketKey(t)} ${t.title}`,
      link: `/approvals/${a.id}`,
      ticketId,
      approvalId: a.id,
      email: {
        intro: "This request needs your approval:",
        html: t.descriptionHtml ?? "",
        buttons: decide ? [{ label: "Review and decide", href: decide }] : [],
        standalone: true,
      },
    });
  }
}

export async function submitRequest(actor: Actor, raw: z.input<typeof SubmitRequestInput>, now = new Date()) {
  const input = SubmitRequestInput.parse(raw);
  const item = await getCatalogItem(input.item);
  if (!item.isActive) throw new NotFoundError("That catalog item isn't available.");
  const fields = fieldDefs(item);
  const parsed = formSchema(fields).safeParse(input.formData);
  if (!parsed.success) throw new BadRequestError(parsed.error.issues.map((i) => i.message).join(" "));
  const formData = parsed.data;

  return mutate(actor, async (tx) => {
    // People and sites named in the answers must exist.
    for (const f of fields.filter((x) => x.type === "USER" && formData[x.key])) {
      if (!(await tx.user.findUnique({ where: { id: formData[f.key] as string } })))
        throw new BadRequestError(`${f.label}: pick a person.`);
    }
    for (const f of fields.filter((x) => x.type === "SITE" && formData[x.key])) {
      if (!(await tx.site.findUnique({ where: { id: formData[f.key] as string } })))
        throw new BadRequestError(`${f.label}: pick a site.`);
    }
    const files = fields
      .filter((f) => f.type === "ATTACHMENT")
      .flatMap((f) => (formData[f.key] as string[] | undefined) ?? []);
    const firstText = fields.find((f) => f.type === "TEXT" && f.required && typeof formData[f.key] === "string");
    const title = firstText ? `${item.name}: ${formData[firstText.key] as string}` : item.name;
    const siteField = fields.find((f) => f.type === "SITE" && formData[f.key]);

    const created = await createTicketTx(
      tx,
      actor,
      {
        type: "SERVICE_REQUEST",
        title: title.slice(0, 200),
        descriptionHtml: await answersHtml(tx, fields, formData),
        urgency: item.defaultUrgency,
        siteId: siteField ? (formData[siteField.key] as string) : null,
        onBehalfOfId: input.onBehalfOfId ?? null,
        serviceId: null,
        categoryId: null,
        subcategoryId: null,
        assignmentGroupId: null,
        assigneeId: null,
        ccUserIds: [],
        attachmentIds: [],
      },
      {
        now,
        catalog: {
          itemId: item.id,
          formData,
          assignmentGroupId: item.defaultGroupId,
          serviceId: item.serviceId,
          categoryId: item.categoryId,
        },
      },
    );
    await claimAttachments(tx, actor, files, { ticketId: created.id });

    const requester = await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { managerId: true } });
    let autoApproved = 0;
    for (const step of item.approvalSteps) {
      const who = await resolveApprover(tx, step, {
        formData,
        requesterManagerId: requester.managerId,
        defaultGroupId: item.defaultGroupId,
      });
      // The approver asked for it themselves (a manager requesting for their new hire): approved.
      const self = who.approverId === actor.userId;
      if (self) autoApproved++;
      await tx.approval.create({
        data: {
          ticketId: created.id,
          step: step.step,
          source: step.source,
          approverId: who.approverId,
          groupId: who.groupId,
          status: self ? "APPROVED" : "PENDING",
          ...(self
            ? { decidedById: actor.userId, decidedAt: now, decidedVia: "PORTAL", comment: "Requested by the approver." }
            : {}),
        },
      });
    }
    const pending = item.approvalSteps.length - autoApproved;
    const ticket = await tx.ticket.findUniqueOrThrow({ where: { id: created.id } });
    if (pending > 0) {
      await applyStatus(tx, actor, ticket, { status: "AWAITING_APPROVAL" }, now, { reason: "approval needed" });
      await notifyCurrentStep(tx, created.id);
    } else {
      await startFulfilment(tx, actor, created.id, now);
    }
    await audit(tx, {
      action: "catalog.request",
      entityType: "ticket",
      entityId: created.id,
      summary: `${created.key}: ${item.name} requested`,
      after: { item: item.slug, approvals: item.approvalSteps.length, autoApproved },
    });
    return { id: created.id, key: created.key, awaitingApproval: pending > 0 };
  });
}

// ─────────────────────────────────────────────── Deciding

export const DecideInput = z.object({
  approvalId: z.uuid(),
  decision: z.enum(["APPROVED", "REJECTED"]),
  comment: z.string().trim().max(2000).nullish(),
  /**
   * How the approver got here: the portal, the link in the approval email (proposal C), or the
   * approval card in Teams (§13.1 F; only the bot says so: the browser's action takes the first two).
   */
  via: z.enum(["PORTAL", "EMAIL", "TEAMS"]).default("PORTAL"),
});

/** Whether the actor may decide this approval (named, a member of its group, or an override). */
export function mayDecide(actor: Actor, a: { approverId: string | null; groupId: string | null }) {
  return can(actor, "approval.decide", { type: "APPROVAL", approverId: a.approverId, groupId: a.groupId });
}

export async function decideApproval(actor: Actor, raw: z.input<typeof DecideInput>, now = new Date()) {
  const input = DecideInput.parse(raw);
  if (input.decision === "REJECTED" && !input.comment) throw new BadRequestError("Say why, so they know.");
  return mutate(actor, async (tx) => {
    const a = await tx.approval.findUnique({ where: { id: input.approvalId }, include: { ticket: true } });
    if (!a || a.ticket.deletedAt) throw new NotFoundError("Approval not found.");
    // Its approval cards in Teams show the decision (a High-risk change's first approval moves no status).
    queueTeamsTicketCard(a.ticketId);
    // A change's approval: the group, two people for High risk, never its own (PLAN §13.1 H).
    if (a.ticket.type === "CHANGE") {
      const { decideChangeTx } = await import("./changes");
      return decideChangeTx(tx, actor, a, input, now);
    }
    if (!mayDecide(actor, a)) throw new ForbiddenError("This approval is for someone else.");
    if (a.status !== "PENDING") throw new ConflictError(`This was already ${a.status.toLowerCase()}.`);
    const earlier = await tx.approval.count({
      where: { ticketId: a.ticketId, status: "PENDING", step: { lt: a.step } },
    });
    if (earlier) throw new ConflictError("An earlier approval step is still waiting.");

    await tx.approval.update({
      where: { id: a.id },
      data: {
        status: input.decision,
        decidedById: actor.userId,
        decidedAt: now,
        decidedVia: input.via as DecisionChannel,
        comment: input.comment ?? null,
      },
    });
    const key = ticketKey(a.ticket);
    await audit(tx, {
      action: input.decision === "APPROVED" ? "approval.approve" : "approval.reject",
      entityType: "ticket",
      entityId: a.ticketId,
      summary: `${key} ${input.decision === "APPROVED" ? "approved" : "rejected"} by ${actor.displayName} (step ${a.step}, via ${input.via.toLowerCase()})`,
      after: { approvalId: a.id, comment: input.comment ?? null },
    });

    if (input.decision === "REJECTED") {
      await tx.approval.updateMany({
        where: { ticketId: a.ticketId, status: "PENDING" },
        data: { status: "CANCELLED" },
      });
      await applyStatus(tx, actor, a.ticket, { status: "REJECTED", resolutionNotes: input.comment ?? undefined }, now, {
        reason: `rejected by ${actor.displayName}`,
      });
      return { status: "REJECTED" as const };
    }
    const remaining = await tx.approval.count({ where: { ticketId: a.ticketId, status: "PENDING" } });
    if (remaining) {
      await notifyCurrentStep(tx, a.ticketId);
      return { status: "AWAITING_APPROVAL" as const };
    }
    await startFulfilment(tx, actor, a.ticketId, now);
    await notify(tx, {
      userIds: [a.ticket.requesterId, a.ticket.onBehalfOfId],
      actorId: actor.userId,
      event: "approval.approved",
      title: `${key} was approved; IT is on it`,
      link: `/tickets/${key}`,
      ticketId: a.ticketId,
    });
    return { status: "FULFILLING" as const };
  });
}

/** What's waiting for the actor's decision (the current step only). */
export async function myPendingApprovals(actor: Actor) {
  const rows = await db.approval.findMany({
    where: {
      status: "PENDING",
      ticket: { deletedAt: null },
      OR: [{ approverId: actor.userId }, ...(actor.groupIds.length ? [{ groupId: { in: actor.groupIds } }] : [])],
    },
    include: {
      ticket: {
        select: {
          id: true,
          type: true,
          number: true,
          title: true,
          createdAt: true,
          requesterId: true,
          assigneeId: true,
          requester: { select: { name: true } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  if (!rows.length) return [];
  // A change's approvals: not the actor's own change, nor a second approval of one they approved;
  // a High-risk change's two approvals show once.
  const { changeApprovalAccess } = await import("./changes");
  const seen = new Set<string>();
  for (const r of [...rows]) {
    if (r.ticket.type !== "CHANGE") continue;
    const round = `${r.ticketId}:${r.step}`;
    const access = await changeApprovalAccess(db, r, r.ticket);
    if (seen.has(round) || !can(actor, "approval.decide", access)) rows.splice(rows.indexOf(r), 1);
    seen.add(round);
  }
  // Only the current step of each request: a later step waits until the earlier ones are decided.
  const firstPending = new Map<string, number>();
  for (const p of await db.approval.findMany({
    where: { ticketId: { in: [...new Set(rows.map((r) => r.ticketId))] }, status: "PENDING" },
    select: { ticketId: true, step: true },
  })) {
    firstPending.set(p.ticketId, Math.min(p.step, firstPending.get(p.ticketId) ?? Infinity));
  }
  return rows.filter((r) => firstPending.get(r.ticketId) === r.step).map((r) => ({ ...r, key: ticketKey(r.ticket) }));
}

/** The actor's recent decisions, for the Approvals page. */
export async function myRecentDecisions(actor: Actor, take = 20) {
  const rows = await db.approval.findMany({
    where: { decidedById: actor.userId, status: { in: ["APPROVED", "REJECTED"] }, ticket: { deletedAt: null } },
    orderBy: { decidedAt: "desc" },
    take,
    include: { ticket: { select: { type: true, number: true, title: true, status: true } } },
  });
  return rows.map((r) => ({ ...r, key: ticketKey(r.ticket) }));
}

export async function getApproval(actor: Actor, id: string): Promise<ApprovalView> {
  const a = await loadApproval(id);
  if (!a || a.ticket.deletedAt) throw new NotFoundError("Approval not found.");
  if (a.ticket.type === "CHANGE") {
    // A change: the group decides (never its own raiser or implementer); a High-risk change's two
    // approvals share one link, so a decided one shows the open one beside it.
    const { changeApprovalAccess, getChangeView, openApprovalOf } = await import("./changes");
    const open = await openApprovalOf(db, a);
    const shown = open && open.id !== a.id ? (await loadApproval(open.id))! : a;
    const canDecide =
      shown.status === "PENDING" && can(actor, "approval.decide", await changeApprovalAccess(db, shown, shown.ticket));
    if (!canDecide && !can(actor, "tickets.work") && !mayDecide(actor, shown))
      throw new NotFoundError("Approval not found.");
    return { ...shown, key: ticketKey(shown.ticket), canDecide, change: await getChangeView(db, shown.ticketId) };
  }
  const canDecide = mayDecide(actor, a);
  const isRequester = a.ticket.requesterId === actor.userId || a.ticket.onBehalfOfId === actor.userId;
  if (!canDecide && !isRequester && !can(actor, "tickets.work")) throw new NotFoundError("Approval not found.");
  return { ...a, key: ticketKey(a.ticket), canDecide, change: null };
}

type LoadedApproval = NonNullable<Awaited<ReturnType<typeof loadApproval>>>;
export type ApprovalView = LoadedApproval & {
  key: string;
  canDecide: boolean;
  change: Awaited<ReturnType<typeof import("./changes").getChangeView>> | null;
};

async function loadApproval(id: string) {
  return db.approval.findUnique({
    where: { id },
    include: {
      approver: { select: { id: true, name: true } },
      decidedBy: { select: { id: true, name: true } },
      group: { select: { id: true, name: true } },
      ticket: {
        include: {
          requester: { select: { id: true, name: true, jobTitle: true, department: true } },
          onBehalfOf: { select: { id: true, name: true } },
          catalogItem: { select: { name: true } },
          approvals: {
            orderBy: { step: "asc" },
            include: {
              approver: { select: { name: true } },
              decidedBy: { select: { name: true } },
              group: { select: { name: true } },
            },
          },
        },
      },
    },
  });
}

// ─────────────────────────────────────────────── The checklist

export async function setTaskDone(actor: Actor, raw: { taskId: string; done: boolean }, now = new Date()) {
  const input = z.object({ taskId: z.uuid(), done: z.boolean() }).parse(raw);
  if (!can(actor, "tickets.work")) throw new ForbiddenError();
  return mutate(actor, async (tx) => {
    const task = await tx.ticketTask.findUnique({ where: { id: input.taskId }, include: { ticket: true } });
    if (!task || task.ticket.deletedAt) throw new NotFoundError("Task not found.");
    if (task.isDone === input.done) {
      unchanged();
      return { allDone: false };
    }
    await tx.ticketTask.update({
      where: { id: task.id },
      data: input.done
        ? { isDone: true, doneAt: now, doneById: actor.userId }
        : { isDone: false, doneAt: null, doneById: null },
    });
    await audit(tx, {
      action: input.done ? "ticket.task.done" : "ticket.task.reopen",
      entityType: "ticket",
      entityId: task.ticketId,
      summary: `${ticketKey(task.ticket)}: "${task.title}" ${input.done ? "done" : "not done"}`,
    });
    const open = await tx.ticketTask.count({ where: { ticketId: task.ticketId, isDone: false } });
    return { allDone: open === 0 };
  });
}

// ─────────────────────────────────────────────── Admin → Catalog

const json = (v: unknown) => (v == null ? Prisma.DbNull : (v as Prisma.InputJsonValue));

/**
 * Creates or replaces a catalog item: its details, form, approval chain and checklist, in one
 * transaction. Fields and approval steps are rewritten (nothing refers to their rows; answers
 * are kept by key). Task templates keep their ids so open requests' tasks stay linked.
 */
export async function saveCatalogItem(actor: Actor, raw: CatalogItemInput) {
  if (!can(actor, "catalog.manage")) throw new ForbiddenError();
  const input = CatalogItemInput.parse(raw);
  return mutate(actor, async (tx) => {
    const clash = await tx.catalogItem.findUnique({ where: { slug: input.slug }, select: { id: true } });
    if (clash && clash.id !== input.id) throw new ConflictError(`Another item already uses "${input.slug}".`);
    const before = input.id
      ? await tx.catalogItem.findUnique({
          where: { id: input.id },
          include: { fields: true, approvalSteps: true, taskTemplates: true },
        })
      : null;
    if (input.id && !before) throw new NotFoundError("That catalog item doesn't exist.");

    const data = {
      slug: input.slug,
      name: input.name,
      description: input.description,
      icon: input.icon || null,
      serviceId: input.serviceId,
      categoryId: input.categoryId,
      defaultGroupId: input.defaultGroupId,
      defaultUrgency: input.defaultUrgency,
      isActive: input.isActive,
      sortOrder: input.sortOrder,
    };
    const item = before
      ? await tx.catalogItem.update({ where: { id: before.id }, data })
      : await tx.catalogItem.create({ data });

    await tx.formField.deleteMany({ where: { catalogItemId: item.id } });
    await tx.formField.createMany({
      data: input.fields.map((f, i) => ({
        catalogItemId: item.id,
        key: f.key,
        label: f.label,
        type: f.type,
        required: f.required,
        helpText: f.helpText || null,
        options: f.type === "SELECT" || f.type === "MULTI_SELECT" ? json(f.options) : Prisma.DbNull,
        showIf: json(f.showIf),
        sortOrder: i,
      })),
    });

    await tx.catalogApprovalStep.deleteMany({ where: { catalogItemId: item.id } });
    await tx.catalogApprovalStep.createMany({
      data: input.approvals.map((a, i) => ({
        catalogItemId: item.id,
        step: i + 1,
        source: a.source,
        userId: a.source === "NAMED_USER" ? a.userId : null,
        groupId: a.source === "GROUP" ? a.groupId : null,
      })),
    });

    const keep = new Set(input.tasks.map((t) => t.id).filter(Boolean));
    const known = new Set(before?.taskTemplates.map((t) => t.id) ?? []);
    await tx.catalogTaskTemplate.deleteMany({
      where: { catalogItemId: item.id, id: { notIn: [...keep] as string[] } },
    });
    for (const [i, t] of input.tasks.entries()) {
      const row = {
        title: t.title,
        description: t.description,
        assignmentGroupId: t.assignmentGroupId,
        condition: json(t.condition),
        sortOrder: i,
      };
      if (t.id && known.has(t.id)) await tx.catalogTaskTemplate.update({ where: { id: t.id }, data: row });
      else await tx.catalogTaskTemplate.create({ data: { ...row, catalogItemId: item.id } });
    }

    const shape = (x: { name: string; isActive: boolean }, fields: number, steps: number, tasks: number) => ({
      name: x.name,
      isActive: x.isActive,
      fields,
      approvalSteps: steps,
      tasks,
    });
    await audit(tx, {
      action: before ? "catalog.update" : "catalog.create",
      entityType: "catalog_item",
      entityId: item.id,
      summary: `${before ? "Changed" : "Added"} the catalog item "${item.name}"`,
      before: before
        ? shape(before, before.fields.length, before.approvalSteps.length, before.taskTemplates.length)
        : undefined,
      after: shape(item, input.fields.length, input.approvals.length, input.tasks.length),
    });
    return item;
  });
}

/** Deletes an item nobody has requested yet; items with requests can only be turned off. */
export async function deleteCatalogItem(actor: Actor, id: string) {
  if (!can(actor, "catalog.manage")) throw new ForbiddenError();
  return mutate(actor, async (tx) => {
    const item = await tx.catalogItem.findUnique({ where: { id }, include: { _count: { select: { tickets: true } } } });
    if (!item) throw new NotFoundError("That catalog item doesn't exist.");
    if (item._count.tickets)
      throw new ConflictError("People have already requested this item. Turn it off instead, so old requests keep it.");
    await tx.catalogItem.delete({ where: { id } });
    await audit(tx, {
      action: "catalog.delete",
      entityType: "catalog_item",
      entityId: id,
      summary: `Deleted the catalog item "${item.name}"`,
      before: { name: item.name, slug: item.slug },
    });
  });
}

// ─────────────────────────────────────────────── Bootstrap: the seven items (proposal I)

export async function seedCatalog(tx: Tx, items: CatalogSeed[]): Promise<number> {
  let created = 0;
  for (const [i, item] of items.entries()) {
    if (await tx.catalogItem.findUnique({ where: { slug: item.slug } })) continue;
    const service = item.service ? await tx.service.findUnique({ where: { name: item.service } }) : null;
    const row = await tx.catalogItem.create({
      data: {
        slug: item.slug,
        name: item.name,
        description: item.description,
        icon: item.icon,
        defaultUrgency: item.defaultUrgency,
        serviceId: service?.id ?? null,
        sortOrder: i,
      },
    });
    await tx.formField.createMany({
      data: item.fields.map((f, j) => ({
        catalogItemId: row.id,
        key: f.key,
        label: f.label,
        type: f.type,
        required: f.required ?? false,
        helpText: f.helpText ?? null,
        options: (f.options ?? undefined) as Prisma.InputJsonValue | undefined,
        showIf: (f.showIf ?? undefined) as Prisma.InputJsonValue | undefined,
        sortOrder: j,
      })),
    });
    await tx.catalogApprovalStep.createMany({
      data: item.approvals.map((_, j) => ({ catalogItemId: row.id, step: j + 1, source: "MANAGER" as const })),
    });
    await tx.catalogTaskTemplate.createMany({
      data: item.tasks.map((t, j) => ({
        catalogItemId: row.id,
        title: t.title,
        description: t.description ?? null,
        condition: (t.condition ?? undefined) as Prisma.InputJsonValue | undefined,
        sortOrder: j,
      })),
    });
    created++;
  }
  return created;
}
