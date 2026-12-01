import "server-only";
import { Readable } from "node:stream";
import { INLINE_IMAGE_TYPES, safeFilename } from "@/features/docs/service/attachments";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { db, type Tx } from "@/server/db";
import { BadRequestError, ForbiddenError, NotFoundError } from "@/server/errors";
import { afterCommit, mutate } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { getSetting } from "@/server/settings";
import { newStorageKey, storage } from "@/server/storage";

/**
 * Files on tickets: attached to the ticket (description) or to a reply/note. They go through
 * the same storage, size limit and ClamAV scan as docs files, and are served by /api/files/[id]
 * after the ticket checks below.
 *
 * A file can be uploaded before its ticket or reply exists (the new-ticket form): it then belongs
 * to nobody but the uploader until claimAttachments() gives it to the ticket.
 */
export async function uploadTicketFile(actor: Actor, input: { file: File; ticketId?: string }) {
  if (input.ticketId) {
    const { accessOf } = await import("./tickets");
    const t = await db.ticket.findFirst({
      where: { id: input.ticketId, deletedAt: null },
      include: {
        participants: { select: { userId: true } },
        approvals: { select: { approverId: true, groupId: true } },
      },
    });
    if (!t || !can(actor, "ticket.view", accessOf(t))) throw new NotFoundError("Ticket not found.");
    if (!can(actor, "ticket.reply", accessOf(t)) && !can(actor, "ticket.note", accessOf(t))) throw new ForbiddenError();
  }
  if (input.file.size === 0) throw new BadRequestError("The file is empty.");
  const maxBytes = (await getSetting("files.maxUploadMb")) * 1024 * 1024;
  const contentType = input.file.type || "application/octet-stream";
  const kind = INLINE_IMAGE_TYPES.has(contentType) ? "IMAGE" : "FILE";
  const key = newStorageKey();
  const { size, sha256 } = await storage().put(key, Readable.fromWeb(input.file.stream() as never), maxBytes);
  try {
    return await mutate(actor, async (tx) => {
      const a = await tx.attachment.create({
        data: {
          kind,
          storageKey: key,
          filename: safeFilename(input.file.name),
          contentType,
          sizeBytes: BigInt(size),
          sha256,
          uploadedById: actor.userId,
        },
      });
      await audit(tx, {
        action: "attachment.upload",
        entityType: "attachment",
        entityId: a.id,
        summary: a.filename,
        after: { ticketId: input.ticketId ?? null, size, contentType },
      });
      afterCommit(() => enqueue("files", "scan", { attachmentId: a.id }));
      return { id: a.id, url: `/api/files/${a.id}`, filename: a.filename, kind, size, scanStatus: a.scanStatus };
    });
  } catch (err) {
    await storage().delete(key);
    throw err;
  }
}

/**
 * Gives uploaded files to a ticket (and a reply). Only the uploader's unclaimed files qualify,
 * so nobody can pull someone else's file into a ticket.
 */
export async function claimAttachments(
  tx: Tx,
  actor: Actor,
  ids: string[],
  owner: { ticketId: string; commentId?: string },
): Promise<void> {
  if (!ids.length) return;
  const rows = await tx.attachment.findMany({
    where: { id: { in: ids }, deletedAt: null, pageId: null, ticketId: null, uploadedById: actor.userId },
    select: { id: true },
  });
  if (rows.length !== new Set(ids).size)
    throw new BadRequestError("Some attachments couldn't be found. Upload them again.");
  await tx.attachment.updateMany({
    where: { id: { in: rows.map((r) => r.id) } },
    data: { ticketId: owner.ticketId, commentId: owner.commentId ?? null },
  });
}

/**
 * Download checks for a ticket's file: whoever can see the ticket; a file on an internal note
 * only for agents. A file not yet given to a ticket: only its uploader.
 */
export async function assertTicketFileAccess(
  actor: Actor,
  a: { ticketId: string | null; commentId: string | null; uploadedById: string | null },
): Promise<void> {
  if (!a.ticketId) {
    if (a.uploadedById !== actor.userId) throw new NotFoundError();
    return;
  }
  const { accessOf } = await import("./tickets");
  const t = await db.ticket.findFirst({
    where: { id: a.ticketId, deletedAt: null },
    include: { participants: { select: { userId: true } }, approvals: { select: { approverId: true, groupId: true } } },
  });
  if (!t || !can(actor, "ticket.view", accessOf(t))) throw new NotFoundError();
  if (a.commentId) {
    const c = await db.ticketComment.findUnique({ where: { id: a.commentId }, select: { visibility: true } });
    if (c?.visibility === "INTERNAL" && !can(actor, "ticket.viewInternal", accessOf(t))) throw new NotFoundError();
  }
}
