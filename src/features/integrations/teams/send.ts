import "server-only";
import { toActivityParams, type ActivityLike } from "@microsoft/teams.api";
import { UnrecoverableError } from "bullmq";
import { createHash } from "node:crypto";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { mutate, unchanged } from "@/server/mutate";
import { buildTeamsApp, type TeamsRuntime } from "./app";
import { ChannelRef, PersonalRef } from "./conversations";
import { botCredentials, loadTeamsSettings, type TeamsSettings } from "./settings";

/**
 * Sending to Teams from the worker (PLAN.md §13.2): proactive messages and updates to cards
 * already sent, on the `teams` queue. A 429 waits as long as Teams asks (a few times) before the
 * job's own retries take over; a conversation the bot was removed from is forgotten.
 */

/** Log-style records for Admin → Teams and the health check (not audited, like tunnel visits). */
export const LAST_SEND_KEY = "teams.lastSend";
export const LAST_SEND_ERROR_KEY = "teams.lastSendError";

export class TeamsOffError extends UnrecoverableError {
  constructor() {
    super("Teams is off in IT Hub, or the bot has no credentials.");
  }
}

let cached: { key: string; runtime: TeamsRuntime } | undefined;

async function sender(): Promise<TeamsRuntime> {
  const s = await loadTeamsSettings();
  if (!s.enabled || !botCredentials(s)) throw new TeamsOffError();
  const key = createHash("sha256")
    .update(JSON.stringify([s.botAppId, s.secret, s.tenantId, s.cloud, s.defaultServiceUrl]))
    .digest("hex");
  if (cached?.key !== key) cached = { key, runtime: buildTeamsApp(s) };
  return cached.runtime;
}

/** A send's HTTP status and Retry-After, from the SDK's (axios) error. */
function failureOf(err: unknown): { status?: number; retryAfterS?: number; code?: string } {
  const res = (err as { response?: { status?: number; headers?: Record<string, unknown>; data?: unknown } }).response;
  const retry = Number(res?.headers?.["retry-after"]);
  const code = (res?.data as { error?: { code?: string } } | undefined)?.error?.code;
  return { status: res?.status, retryAfterS: Number.isFinite(retry) ? retry : undefined, code };
}

async function noteState(key: string, value: Record<string, string>): Promise<void> {
  await db.systemState
    .upsert({ where: { key }, create: { key, value: { ...value } }, update: { value: { ...value } } })
    .catch((err: unknown) => logger.warn({ err }, "couldn't note a Teams send"));
}

/** Forgets a conversation Teams says the bot isn't in any more (uninstalled, or removed from the team). */
async function forget(refId: string): Promise<void> {
  await mutate(systemActor(), async (tx) => {
    const row = await tx.teamsConversationRef.findUnique({ where: { id: refId } });
    if (!row) return unchanged();
    await tx.teamsConversationRef.delete({ where: { id: refId } });
    await audit(tx, {
      action: "teams.conversation.remove",
      entityType: row.userId ? "user" : "teams_team",
      entityId: row.userId ?? row.channelKey,
      summary: "Teams says IT Hub's app isn't there any more",
    });
  });
}

export interface SendTarget {
  id: string;
  serviceUrl: string;
  conversationId: string;
}

export async function targetOf(refId: string): Promise<SendTarget | null> {
  const row = await db.teamsConversationRef.findUnique({ where: { id: refId } });
  if (!row) return null;
  const ref = row.userId ? PersonalRef.safeParse(row.reference) : ChannelRef.safeParse(row.reference);
  if (!ref.success) return null;
  return { id: row.id, serviceUrl: ref.data.serviceUrl, conversationId: ref.data.conversationId };
}

/**
 * Sends `activity` to a saved conversation, or replaces activity `updateId` there. Returns the
 * message's ID, or null when the conversation (or, for an update, the message) is gone.
 */
export async function deliver(
  target: SendTarget,
  activity: ActivityLike,
  opts: { updateId?: string; settings?: TeamsSettings } = {},
): Promise<string | null> {
  const runtime = opts.settings ? buildTeamsApp(opts.settings) : await sender();
  const api = runtime.app.api.clone({ serviceUrl: target.serviceUrl });
  const ops = api.conversations.activities(target.conversationId);
  for (let attempt = 0; ; attempt++) {
    try {
      const params = toActivityParams(activity);
      const res = opts.updateId ? await ops.update(opts.updateId, params) : await ops.create(params);
      await noteState(LAST_SEND_KEY, { at: new Date().toISOString() });
      return res.id ?? opts.updateId ?? "";
    } catch (err) {
      const f = failureOf(err);
      if (f.status === 429 && attempt < 3) {
        await new Promise((r) => setTimeout(r, Math.min((f.retryAfterS ?? 2 ** attempt) * 1000, 30_000)));
        continue;
      }
      const message =
        f.status === 403 || f.status === 404
          ? `Teams says the bot isn't in that conversation any more (HTTP ${f.status}${f.code ? `, ${f.code}` : ""}).`
          : f.status
            ? `Teams refused the message (HTTP ${f.status}${f.code ? `, ${f.code}` : ""}).`
            : `Couldn't send to Teams: ${(err as Error).message}`;
      if ((f.status === 403 || f.status === 404) && opts.updateId) return null; // that message is gone: the caller forgets it
      await noteState(LAST_SEND_ERROR_KEY, { at: new Date().toISOString(), error: message });
      if (f.status === 403 || f.status === 404) {
        await forget(target.id);
        return null;
      }
      if (f.status && f.status >= 400 && f.status < 500 && f.status !== 429) throw new UnrecoverableError(message);
      throw new Error(message);
    }
  }
}

/** Admin → Teams' "Send me a test message": a short message in the Admin's chat with the bot. */
export async function sendTestMessage(userId: string): Promise<void> {
  const row = await db.teamsConversationRef.findFirst({ where: { userId }, select: { id: true } });
  if (!row) throw new UnrecoverableError("The bot can't message this person: the app isn't installed for them.");
  const target = await targetOf(row.id);
  if (!target) throw new UnrecoverableError("The saved Teams conversation can't be read.");
  await deliver(target, { type: "message", text: "This is a test message from IT Hub. Teams messages work." });
}
