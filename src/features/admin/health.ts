import "server-only";
import { statfs } from "node:fs/promises";
import { clamPing } from "@/server/clamav";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { checkEntraDiscovery } from "@/server/entra";
import { emailHealth } from "@/features/tickets/email/setup";
import { adHealth } from "@/features/integrations/ad/setup";
import { aiHealth } from "@/features/ai/setup";
import { ninjaOneHealth } from "@/features/integrations/ninjaone/service";
import { teamsHealth } from "@/features/integrations/teams/service";
import { gotenbergHealthy } from "@/server/gotenberg";
import { tunnelHealth } from "./tunnel";
import { getQueue, queues, redis, WORKER_HEARTBEAT_KEY, type QueueName } from "@/server/queue";

export type CheckStatus = "ok" | "degraded" | "down";

export interface CheckResult {
  name: string;
  status: CheckStatus;
  ms: number;
  detail?: string;
}

export interface HealthReport {
  status: CheckStatus;
  checkedAt: string;
  checks: CheckResult[];
}

const BACKUP_MAX_AGE_HOURS = 26;

async function timed(name: string, fn: () => Promise<Omit<CheckResult, "name" | "ms">>): Promise<CheckResult> {
  const start = performance.now();
  try {
    const r = await Promise.race([
      fn(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), 5_000)),
    ]);
    return { name, ms: Math.round(performance.now() - start), ...r };
  } catch (err) {
    return { name, status: "down", ms: Math.round(performance.now() - start), detail: (err as Error).message };
  }
}

/**
 * Deep health for SolarWinds: dependencies plus operational signals.
 * "down" on a critical check → HTTP 503. Details are short and contain no secrets.
 */
export async function deepHealth(): Promise<HealthReport> {
  const checks = await Promise.all([
    timed("database", async () => {
      await db.$queryRaw`SELECT 1`;
      return { status: "ok" };
    }),
    timed("redis", async () => ({ status: (await redis().ping()) === "PONG" ? "ok" : "down" })),
    timed("worker", async () => {
      const beat = await redis().get(WORKER_HEARTBEAT_KEY);
      if (!beat) return { status: "down", detail: "no heartbeat" };
      const ageS = (Date.now() - Date.parse(beat)) / 1000;
      return ageS < 60 ? { status: "ok" } : { status: "down", detail: `last heartbeat ${Math.round(ageS)}s ago` };
    }),
    // Microsoft sign-in needs Entra's metadata; "down" here means the sign-in button can't work.
    timed("entra", () => checkEntraDiscovery()),
    timed("clamav", async () => ({ status: (await clamPing()) ? "ok" : "down" })),
    timed("gotenberg", async () => ({ status: (await gotenbergHealthy()) ? "ok" : "down" })),
    timed("disk", async () => {
      const s = await statfs(config().FILES_ROOT);
      const freeBytes = s.bavail * s.bsize;
      const freePct = (s.bavail / s.blocks) * 100;
      const detail = `${(freeBytes / 1e9).toFixed(1)} GB free (${freePct.toFixed(0)}%)`;
      if (freePct < 5 || freeBytes < 2e9) return { status: "down", detail };
      if (freePct < 15 || freeBytes < 10e9) return { status: "degraded", detail };
      return { status: "ok", detail };
    }),
    timed("backup", async () => {
      const row = await db.systemState.findUnique({ where: { key: "backup.last_success" } });
      if (!row) return { status: "degraded", detail: "no successful backup recorded yet" };
      const at = (row.value as { at?: string }).at;
      const ageH = at ? (Date.now() - Date.parse(at)) / 3_600_000 : Infinity;
      return ageH <= BACKUP_MAX_AGE_HOURS
        ? { status: "ok", detail: `last success ${ageH.toFixed(1)} h ago` }
        : { status: "down", detail: `last success ${Number.isFinite(ageH) ? ageH.toFixed(1) + " h" : "unknown"} ago` };
    }),
    timed("ad", () => adHealth()),
    timed("email", () => emailHealth()),
    timed("ai", () => aiHealth()), // never critical: IT Hub works without AI
    timed("tunnel", () => tunnelHealth()), // remote access; inside the network IT Hub still works
    timed("ninjaone", () => ninjaOneHealth()), // pulling tickets until the switch-over; never critical
    timed("teams", () => teamsHealth()), // degraded, never down, when sending to Teams fails
    timed("jobs", async () => {
      const failed = await Promise.all(
        (Object.keys(queues) as QueueName[]).map(async (q) => (await getQueue(q).getJobCounts("failed")).failed ?? 0),
      );
      const total = failed.reduce((a, b) => a + b, 0);
      return total === 0 ? { status: "ok" } : { status: "degraded", detail: `${total} failed job(s)` };
    }),
  ]);

  // `ad` reports "ok" while AD sign-in is off; when it's on, most people sign in through it.
  const critical = new Set(["database", "redis", "worker", "disk", "backup", "entra", "ad"]);
  const status: CheckStatus = checks.some((c) => c.status === "down" && critical.has(c.name))
    ? "down"
    : checks.some((c) => c.status !== "ok")
      ? "degraded"
      : "ok";
  return { status, checkedAt: new Date().toISOString(), checks };
}
