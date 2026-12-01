import "server-only";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { mutate } from "@/server/mutate";
import { BulkInput, SavedFilterInput } from "../schemas";
import { changeStatus, updateTicket } from "./tickets";

/** Saved queues and bulk changes (PLAN.md §10.3.5). */

export async function saveFilter(actor: Actor, raw: { id?: string; name: string; filter: unknown; shared?: boolean }) {
  const input = SavedFilterInput.parse(raw);
  if (!can(actor, "tickets.work")) throw new ForbiddenError();
  if (input.shared && !can(actor, "tickets.manageSharedFilters"))
    throw new ForbiddenError("Only Admins can share queues.");
  return mutate(actor, async (tx) => {
    const before = input.id ? await tx.savedFilter.findUnique({ where: { id: input.id } }) : null;
    if (input.id && !before) throw new NotFoundError();
    if (before && (before.ownerId ? before.ownerId !== actor.userId : !can(actor, "tickets.manageSharedFilters"))) {
      throw new ForbiddenError();
    }
    const data = { name: input.name, filter: input.filter, ownerId: input.shared ? null : actor.userId };
    const row = before
      ? await tx.savedFilter.update({ where: { id: before.id }, data })
      : await tx.savedFilter.create({ data });
    await audit(tx, {
      action: before ? "saved_filter.update" : "saved_filter.create",
      entityType: "saved_filter",
      entityId: row.id,
      summary: `${before ? "Updated" : "Saved"} queue "${row.name}"${input.shared ? " (shared)" : ""}`,
    });
    return row;
  });
}

export async function deleteFilter(actor: Actor, id: string) {
  return mutate(actor, async (tx) => {
    const row = await tx.savedFilter.findUnique({ where: { id } });
    if (!row) throw new NotFoundError();
    if (row.ownerId ? row.ownerId !== actor.userId : !can(actor, "tickets.manageSharedFilters"))
      throw new ForbiddenError();
    await tx.savedFilter.delete({ where: { id } });
    await audit(tx, {
      action: "saved_filter.delete",
      entityType: "saved_filter",
      entityId: id,
      summary: `Deleted queue "${row.name}"`,
    });
  });
}

/**
 * The same change on many tickets. Each ticket is its own transaction, so one that can't take
 * the change (a closed ticket, a status it can't move to) doesn't stop the others.
 */
export async function bulkUpdate(actor: Actor, raw: unknown) {
  const input = BulkInput.parse(raw);
  if (!can(actor, "tickets.work")) throw new ForbiddenError();
  const failed: Array<{ id: string; error: string }> = [];
  let done = 0;
  for (const id of input.ids) {
    try {
      const fields = {
        ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
        ...(input.assignmentGroupId !== undefined ? { assignmentGroupId: input.assignmentGroupId } : {}),
        ...(input.urgency ? { urgency: input.urgency } : {}),
        ...(input.impact ? { impact: input.impact } : {}),
      };
      if (Object.keys(fields).length) await updateTicket(actor, { id, ...fields });
      if (input.status) await changeStatus(actor, { id, status: input.status });
      done++;
    } catch (err) {
      failed.push({ id, error: err instanceof Error ? err.message : "failed" });
    }
  }
  return { done, failed };
}
