import "server-only";
import { z } from "zod";
import type { Actor } from "@/server/actor";
import { assertCanOn } from "@/server/authz";
import { db } from "@/server/db";
import { redis } from "@/server/queue";
import { PMDocSchema } from "../content/doc-schema";

/**
 * Autosave buffer (every 10 s while editing) and "someone else is editing" presence.
 * Drafts are a personal working copy, not a revision, so they're written directly without an
 * audit event (the revision created on Save is audited). Presence lives in Redis with a TTL.
 */

export const SaveDraftInput = z.object({
  pageId: z.uuid(),
  title: z.string().max(200),
  content: PMDocSchema,
  editorMode: z.enum(["WYSIWYG", "MARKDOWN"]).default("WYSIWYG"),
  baseRevisionId: z.uuid().nullish(),
});

export async function saveDraft(actor: Actor, input: z.output<typeof SaveDraftInput>) {
  await assertCanOn(actor, "update", { type: "PAGE", id: input.pageId });
  const data = {
    title: input.title,
    contentJson: input.content as object,
    editorMode: input.editorMode,
    baseRevisionId: input.baseRevisionId ?? null,
  };
  const draft = await db.pageDraft.upsert({
    where: { pageId_userId: { pageId: input.pageId, userId: actor.userId } },
    create: { pageId: input.pageId, userId: actor.userId, ...data },
    update: data,
  });
  return { savedAt: draft.updatedAt };
}

export async function getDraft(actor: Actor, pageId: string) {
  return db.pageDraft.findUnique({ where: { pageId_userId: { pageId, userId: actor.userId } } });
}

export async function discardDraft(actor: Actor, pageId: string) {
  await db.pageDraft.deleteMany({ where: { pageId, userId: actor.userId } });
}

// ── presence

const PRESENCE_TTL_S = 45;
const key = (pageId: string) => `ithub:editing:${pageId}`;

export interface Editor {
  userId: string;
  name: string;
  since: string;
}

/** Marks the actor as editing (call every ~15 s) and returns the OTHER people editing now. */
export async function heartbeatEditing(actor: Actor, pageId: string): Promise<Editor[]> {
  await assertCanOn(actor, "update", { type: "PAGE", id: pageId });
  const r = redis();
  const now = Date.now();
  const existing = await r.hget(key(pageId), actor.userId);
  const since = existing ? (JSON.parse(existing) as { since: string }).since : new Date(now).toISOString();
  await r.hset(key(pageId), actor.userId, JSON.stringify({ name: actor.displayName, since, at: now }));
  await r.expire(key(pageId), PRESENCE_TTL_S);
  const all = await r.hgetall(key(pageId));
  const others: Editor[] = [];
  for (const [userId, raw] of Object.entries(all)) {
    const v = JSON.parse(raw) as { name: string; since: string; at: number };
    if (now - v.at > PRESENCE_TTL_S * 1000) {
      await r.hdel(key(pageId), userId);
      continue;
    }
    if (userId !== actor.userId) others.push({ userId, name: v.name, since: v.since });
  }
  return others;
}

export async function stopEditing(actor: Actor, pageId: string): Promise<void> {
  await redis().hdel(key(pageId), actor.userId);
}
