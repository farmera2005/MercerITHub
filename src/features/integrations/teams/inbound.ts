import "server-only";
import { logger } from "@/server/logger";
import { redis } from "@/server/queue";
import { headerRecord } from "./adapter";
import { TEAMS_MESSAGES_PATH, teamsRuntime } from "./app";
import { onTeamsMessage } from "./bot";

/** Requests a minute the endpoint takes before it answers 429 (Teams retries those). */
const PER_MINUTE = 1200;
/** Bot Framework activities are small; anything bigger isn't one. */
const MAX_BYTES = 512 * 1024;

async function withinLimit(): Promise<boolean> {
  const key = `ithub:teams:rate:${Math.floor(Date.now() / 60_000)}`;
  try {
    const n = await redis().incr(key);
    if (n === 1) await redis().expire(key, 120);
    return n <= PER_MINUTE;
  } catch (err) {
    logger.warn({ err }, "Teams: rate limit check failed; letting the request through");
    return true;
  }
}

/**
 * POST /api/teams/messages (proposal B): the bot's messaging endpoint. Not a `handle()` endpoint:
 * no session, CSRF origin check or OpenAPI entry. It speaks the Bot Framework protocol, and the
 * SDK checks every request's token (issuer, audience = the bot's app ID, signing keys, service
 * address) before anything else runs. Off (503) until an Admin turns Teams on.
 */
export async function handleTeamsRequest(req: Request): Promise<Response> {
  if (!(await withinLimit())) return new Response(null, { status: 429, headers: { "retry-after": "30" } });
  const runtime = await teamsRuntime(onTeamsMessage).catch((err: unknown) => {
    logger.error({ err }, "Teams: couldn't start the bot");
    return null;
  });
  if (!runtime) return Response.json({ error: "Teams isn't turned on in IT Hub." }, { status: 503 });

  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) return new Response(null, { status: 413 });
  const text = await req.text();
  if (text.length > MAX_BYTES) return new Response(null, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Not an activity." }, { status: 400 });
  }
  if (!body || typeof body !== "object") return Response.json({ error: "Not an activity." }, { status: 400 });

  const res = await runtime.adapter.dispatch(TEAMS_MESSAGES_PATH, body, headerRecord(req.headers));
  if (res.status === 401) logger.warn("Teams: refused a request without a valid Bot Framework token");
  return res.body === undefined || res.body === null
    ? new Response(null, { status: res.status })
    : Response.json(res.body, { status: res.status });
}
