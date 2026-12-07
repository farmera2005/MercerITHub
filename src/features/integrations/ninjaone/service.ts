import "server-only";
import type { Actor } from "@/server/actor";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan, can } from "@/server/authz";
import { db } from "@/server/db";
import { BadRequestError, ConflictError, NotFoundError } from "@/server/errors";
import { logger } from "@/server/logger";
import { afterCommit, mutate, unchanged } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { clearSettingsCache, getSettingFresh, writeSetting } from "@/server/settings";
import { resolveSecret, setStoredSecret, type SecretSource } from "@/server/stored-secrets";
import type { Prisma } from "@/generated/prisma/client";
import { NinjaOneClient, NinjaOneError, type N1Board, type NinjaOneApi } from "./client";
import { ninjaOneTicketUrl } from "./mapping";
import { SaveNinjaOneConnectionInput, SaveNinjaOneScopeInput, SetNinjaOnePullInput } from "./schemas";
import { NINJAONE, syncNinjaOne, type SyncCounts, type SyncReport, type SyncWarning } from "./sync";

/**
 * Admin → NinjaOne (decision 45, PLAN.md §10.9): the connection, what comes over, "Import now"
 * (an import job) and "Keep pulling" (a scheduled job). Nothing is ever written to NinjaOne.
 */

/** The last scheduled pull (shown on the page and the health check). */
export const PULL_STATE_KEY = "ninjaone.pull";
/** The boards from the last connection check, for the page's picker (no call to NinjaOne to render it). */
export const BOARDS_KEY = "ninjaone.boards";

export interface PullState {
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastError?: string | null;
  counts?: SyncCounts;
  requests?: number;
}

export interface BoardChoice {
  id: number;
  name: string;
  system: boolean;
  ticketCount?: number;
}

interface BoardsState {
  at: string;
  boards: BoardChoice[];
}

export interface NinjaOneSettings {
  url: string;
  clientId: string;
  secret?: string;
  secretSource: SecretSource;
  /** 0 until one is chosen. */
  boardId: number;
  since: string;
  pullEnabled: boolean;
  pullMinutes: number;
}

export async function loadNinjaOneSettings(): Promise<NinjaOneSettings> {
  const [url, clientId, secret, boardId, since, pullEnabled, pullMinutes] = await Promise.all([
    getSettingFresh("ninjaone.url"),
    getSettingFresh("ninjaone.clientId"),
    resolveSecret("ninjaone_client_secret"),
    getSettingFresh("ninjaone.boardId"),
    getSettingFresh("ninjaone.since"),
    getSettingFresh("ninjaone.pull.enabled"),
    getSettingFresh("ninjaone.pull.minutes"),
  ]);
  return { url, clientId, secret: secret.value, secretSource: secret.source, boardId, since, pullEnabled, pullMinutes };
}

const connected = (s: NinjaOneSettings) => !!(s.url && s.clientId && s.secret);

/** The API client for the saved connection. */
export function clientFor(s: NinjaOneSettings): NinjaOneApi {
  if (!connected(s)) throw new BadRequestError("Connect to NinjaOne first: its address, client ID and secret.");
  return new NinjaOneClient({
    baseUrl: s.url,
    clientId: s.clientId,
    clientSecret: s.secret!,
    perMinute: Number(process.env.NINJAONE_REQUESTS_PER_MINUTE ?? 120),
  });
}

// ── The page

export interface NinjaOneView {
  url: string;
  clientId: string;
  hasSecret: boolean;
  secretSource: SecretSource;
  boardId: number | null;
  since: string;
  boards?: BoardsState;
  connected: boolean;
  /** Connected, with a board chosen: "Import now" works. */
  ready: boolean;
  pull: { enabled: boolean; minutes: number; state?: PullState };
  /** Tickets brought over so far. */
  imported: number;
  importRunning: boolean;
  /** An import has finished (pulling needs one first). */
  importSucceeded: boolean;
  /** The latest import jobs. */
  imports: Array<{
    id: string;
    status: string;
    createdAt: Date;
    finishedAt: Date | null;
    error: string | null;
    counts?: SyncCounts;
  }>;
}

async function readState<T>(key: string): Promise<T | undefined> {
  return ((await db.systemState.findUnique({ where: { key } }))?.value as T | null) ?? undefined;
}

/**
 * Bookkeeping that isn't a change people make (the last pull, the boards seen): written without an
 * audit event, like an import's progress.
 */
async function writeState(key: string, value: object) {
  await db.systemState.upsert({
    where: { key },
    create: { key, value: value as Prisma.InputJsonValue },
    update: { value: value as Prisma.InputJsonValue },
  });
}

export async function getNinjaOneSetup(actor: Actor): Promise<NinjaOneView> {
  assertCan(actor, "admin.settings");
  const s = await loadNinjaOneSettings();
  const [boards, state, imported, succeeded, jobs] = await Promise.all([
    readState<BoardsState>(BOARDS_KEY),
    readState<PullState>(PULL_STATE_KEY),
    db.externalRef.count({ where: { system: NINJAONE, externalType: "ticket" } }),
    db.importJob.count({ where: { kind: "NINJAONE", status: "SUCCEEDED" } }),
    db.importJob.findMany({
      where: { kind: "NINJAONE" },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, status: true, createdAt: true, finishedAt: true, error: true, stats: true },
    }),
  ]);
  return {
    url: s.url,
    clientId: s.clientId,
    hasSecret: !!s.secret,
    secretSource: s.secretSource,
    boardId: s.boardId || null,
    since: s.since,
    boards,
    connected: connected(s),
    ready: connected(s) && !!s.boardId,
    pull: { enabled: s.pullEnabled, minutes: s.pullMinutes, state },
    imported,
    importRunning: jobs.some((j) => j.status === "QUEUED" || j.status === "RUNNING"),
    importSucceeded: succeeded > 0,
    imports: jobs.map(({ stats, ...j }) => ({ ...j, counts: (stats as { counts?: SyncCounts } | null)?.counts })),
  };
}

// ── Connection

export interface NinjaOneCheck {
  ok: boolean;
  message: string;
  boards?: BoardChoice[];
}

/** The board to start from: the system board with the most tickets (normally "All tickets"). */
function defaultBoard(boards: BoardChoice[]): BoardChoice | undefined {
  const all = boards.find((b) => /^all\b/i.test(b.name));
  return (
    all ??
    [...boards].sort((a, b) => Number(b.system) - Number(a.system) || (b.ticketCount ?? 0) - (a.ticketCount ?? 0))[0]
  );
}

/** Signs in to NinjaOne and reads the boards and statuses. Never changes a setting. */
export async function checkNinjaOne(actor: Actor, opts: { api?: NinjaOneApi } = {}): Promise<NinjaOneCheck> {
  assertCan(actor, "admin.settings");
  const s = await loadNinjaOneSettings();
  if (!opts.api && !connected(s)) {
    return { ok: false, message: "Enter NinjaOne's address, the client ID and the client secret first." };
  }
  try {
    const api = opts.api ?? clientFor(s);
    const [boards, statuses] = await Promise.all([api.boards(), api.statuses()]);
    const choices: BoardChoice[] = boards.map((b: N1Board) => ({
      id: b.id,
      name: b.name ?? `Board ${b.id}`,
      system: !!b.system,
      ticketCount: b.ticketCount,
    }));
    await writeState(BOARDS_KEY, { at: new Date().toISOString(), boards: choices } satisfies BoardsState);
    if (!choices.length) {
      return {
        ok: false,
        message: "Connected, but NinjaOne shows no ticket boards: is NinjaOne Ticketing on?",
        boards: [],
      };
    }
    return {
      ok: true,
      message: `Connected: ${choices.length} board(s), ${statuses.length} ticket status(es).`,
      boards: choices,
    };
  } catch (err) {
    if (err instanceof NinjaOneError || err instanceof BadRequestError) return { ok: false, message: err.message };
    logger.warn({ err }, "NinjaOne check failed");
    return { ok: false, message: `The check failed: ${(err as Error).message}` };
  }
}

/** Saves the address, client ID and (when given) the secret, then checks the connection. */
export async function saveNinjaOneConnection(
  actor: Actor,
  raw: SaveNinjaOneConnectionInput,
  opts: { api?: NinjaOneApi } = {},
): Promise<{ check: NinjaOneCheck; view: NinjaOneView }> {
  assertCan(actor, "admin.settings");
  const input = SaveNinjaOneConnectionInput.parse(raw);
  const stored = await resolveSecret("ninjaone_client_secret");
  if (!input.clientSecret && !stored.value) throw new BadRequestError("Enter the client secret.");
  // The saved secret is only ever sent to the address it was entered for.
  const url = await getSettingFresh("ninjaone.url");
  if (!input.clientSecret && stored.source === "app" && url && url !== input.url) {
    throw new BadRequestError("The address changed: enter the client secret again.");
  }
  await mutate(actor, async (tx) => {
    let changed = false;
    changed = (await writeSetting(tx, actor, "ninjaone.url", input.url)) || changed;
    changed = (await writeSetting(tx, actor, "ninjaone.clientId", input.clientId)) || changed;
    if (input.clientSecret && input.clientSecret !== stored.value) {
      await setStoredSecret(tx, actor, "ninjaone_client_secret", input.clientSecret);
      changed = true;
    }
    if (!changed) unchanged();
    afterCommit(() => clearSettingsCache());
  });
  const check = await checkNinjaOne(actor, opts);
  // The first time: start from the board with every ticket.
  const boardId = await getSettingFresh("ninjaone.boardId");
  const pick = check.ok && !boardId ? defaultBoard(check.boards ?? []) : undefined;
  if (pick) {
    await mutate(actor, async (tx) => {
      if (!(await writeSetting(tx, actor, "ninjaone.boardId", pick.id))) unchanged();
      afterCommit(() => clearSettingsCache());
    });
  }
  return { check, view: await getNinjaOneSetup(actor) };
}

/** The board whose tickets come over, and how far back. */
export async function saveNinjaOneScope(actor: Actor, raw: SaveNinjaOneScopeInput): Promise<NinjaOneView> {
  assertCan(actor, "admin.settings");
  const input = SaveNinjaOneScopeInput.parse(raw);
  const boards = await readState<BoardsState>(BOARDS_KEY);
  if (boards && !boards.boards.some((b) => b.id === input.boardId)) {
    throw new BadRequestError("That board isn't in NinjaOne any more; check the connection and pick again.");
  }
  await mutate(actor, async (tx) => {
    let changed = false;
    changed = (await writeSetting(tx, actor, "ninjaone.boardId", input.boardId)) || changed;
    changed = (await writeSetting(tx, actor, "ninjaone.since", input.since)) || changed;
    if (!changed) unchanged();
    afterCommit(() => clearSettingsCache());
  });
  return getNinjaOneSetup(actor);
}

/** Keep pulling: on after an import has finished (so the first pull isn't the whole history). */
export async function setNinjaOnePull(actor: Actor, raw: SetNinjaOnePullInput): Promise<NinjaOneView> {
  assertCan(actor, "admin.settings");
  const input = SetNinjaOnePullInput.parse(raw);
  if (input.enabled) {
    const s = await loadNinjaOneSettings();
    if (!connected(s) || !s.boardId) throw new BadRequestError("Connect to NinjaOne and pick a board first.");
    const done = await db.importJob.findFirst({ where: { kind: "NINJAONE", status: "SUCCEEDED" } });
    if (!done) throw new BadRequestError("Run Import now first; pulling then keeps the tickets up to date.");
  }
  await mutate(actor, async (tx) => {
    let changed = false;
    changed = (await writeSetting(tx, actor, "ninjaone.pull.minutes", input.minutes)) || changed;
    changed = (await writeSetting(tx, actor, "ninjaone.pull.enabled", input.enabled)) || changed;
    if (!changed) unchanged();
    afterCommit(() => clearSettingsCache());
  });
  return getNinjaOneSetup(actor);
}

// ── Import now (a job on Admin → Imports)

export interface NinjaOneJobStats {
  progress?: { phase: string; done: number; total: number };
  counts?: SyncCounts;
  requests?: number;
}
export interface NinjaOneJobDetails {
  warnings: SyncWarning[];
}

export async function startNinjaOneImport(actor: Actor, opts: { inline?: boolean } = {}) {
  assertCan(actor, "admin.imports");
  const s = await loadNinjaOneSettings();
  if (!connected(s) || !s.boardId) throw new BadRequestError("Connect to NinjaOne and pick a board first.");
  const running = await db.importJob.findFirst({ where: { kind: "NINJAONE", status: { in: ["QUEUED", "RUNNING"] } } });
  if (running) throw new ConflictError("A NinjaOne import is already running. Wait for it to finish.");
  return mutate(actor, async (tx) => {
    const options = { url: s.url, boardId: s.boardId, since: s.since };
    const job = await tx.importJob.create({
      data: { kind: "NINJAONE", options, startedById: actor.userId },
    });
    await audit(tx, {
      action: "import.ninjaone.start",
      entityType: "import_job",
      entityId: job.id,
      after: options,
    });
    // One attempt: a failed import is reported, then started again by a person (re-runs are safe).
    if (!opts.inline) afterCommit(() => enqueue("imports", "ninjaone", { importJobId: job.id }, { attempts: 1 }));
    return job;
  });
}

async function finishJob(
  id: string,
  status: "SUCCEEDED" | "FAILED",
  data: { stats?: object; warnings?: object; error?: string },
) {
  await mutate(systemActor("ninjaone"), async (tx) => {
    await tx.importJob.update({ where: { id }, data: { status, finishedAt: new Date(), ...data } });
    await audit(tx, {
      action: status === "SUCCEEDED" ? "import.ninjaone.finish" : "import.ninjaone.failed",
      entityType: "import_job",
      entityId: id,
      after: { status, error: data.error },
    });
  });
}

/** Runs an import job (the worker, or a test with a stand-in API). */
export async function runNinjaOneImportJob(importJobId: string, opts: { api?: NinjaOneApi } = {}) {
  const job = await db.importJob.findUnique({ where: { id: importJobId } });
  if (!job || job.kind !== "NINJAONE") throw new NotFoundError();
  if (job.status !== "QUEUED") return { skipped: true };
  const { boardId, since } = job.options as { boardId: number; since?: string };
  // Progress is bookkeeping for the Imports page (like a page view), so it isn't audited.
  await db.importJob.update({ where: { id: job.id }, data: { status: "RUNNING", startedAt: new Date() } });
  let lastWrite = 0;
  try {
    const api = opts.api ?? clientFor(await loadNinjaOneSettings());
    const report = await syncNinjaOne(api, {
      mode: "import",
      boardId,
      since: since || undefined,
      onProgress: async (progress) => {
        if (Date.now() - lastWrite < 1500 && progress.phase !== "Done") return;
        lastWrite = Date.now();
        await db.importJob.update({
          where: { id: job.id },
          data: { stats: { progress } satisfies NinjaOneJobStats },
        });
      },
    });
    await finishJob(job.id, "SUCCEEDED", {
      stats: { counts: report.counts, requests: report.requests } satisfies NinjaOneJobStats,
      warnings: { warnings: report.warnings } satisfies NinjaOneJobDetails,
    });
    return report;
  } catch (err) {
    logger.error({ err, importJobId }, "NinjaOne import failed");
    await finishJob(job.id, "FAILED", { error: (err as Error).message.slice(0, 500) });
    throw err;
  }
}

// ── Keep pulling (scheduled every minute; runs at the interval set on the page)

export async function pullNinjaOne(
  opts: { api?: NinjaOneApi; now?: Date; force?: boolean } = {},
): Promise<{ skipped?: string; report?: SyncReport }> {
  const s = await loadNinjaOneSettings();
  if (!s.pullEnabled) return { skipped: "off" };
  if (!s.boardId || (!opts.api && !connected(s))) return { skipped: "not set up" };
  const now = opts.now ?? new Date();
  const state = (await readState<PullState>(PULL_STATE_KEY)) ?? {};
  const last = state.lastAttemptAt ? Date.parse(state.lastAttemptAt) : 0;
  // A few seconds' slack: the schedule fires every minute, give or take.
  if (!opts.force && now.getTime() - last < s.pullMinutes * 60_000 - 10_000) return { skipped: "not yet" };
  const importing = await db.importJob.findFirst({
    where: { kind: "NINJAONE", status: { in: ["QUEUED", "RUNNING"] } },
    select: { id: true },
  });
  if (importing) return { skipped: "import running" };
  await writeState(PULL_STATE_KEY, { ...state, lastAttemptAt: now.toISOString() } satisfies PullState);
  try {
    const report = await syncNinjaOne(opts.api ?? clientFor(s), {
      mode: "pull",
      boardId: s.boardId,
      since: s.since || undefined,
    });
    await writeState(PULL_STATE_KEY, {
      lastAttemptAt: now.toISOString(),
      lastSuccessAt: new Date().toISOString(),
      lastError: null,
      counts: report.counts,
      requests: report.requests,
    } satisfies PullState);
    if (report.counts.created || report.counts.updated) {
      logger.info({ counts: report.counts }, "NinjaOne pull brought tickets over");
    }
    return { report };
  } catch (err) {
    const message = (err as Error).message.slice(0, 500);
    logger.warn({ err }, "NinjaOne pull failed");
    await writeState(PULL_STATE_KEY, {
      ...state,
      lastAttemptAt: now.toISOString(),
      lastError: message,
    } satisfies PullState);
    return { skipped: "failed" };
  }
}

/** Admin → NinjaOne's "Pull now": a pull straight away, whatever the interval (while pulling is on). */
export async function pullNinjaOneNow(actor: Actor) {
  assertCan(actor, "admin.settings");
  const s = await loadNinjaOneSettings();
  if (!s.pullEnabled) throw new BadRequestError("Turn on Keep pulling first.");
  await mutate(actor, async (tx) => {
    await audit(tx, { action: "import.ninjaone.pull_now", entityType: "setting", entityId: "ninjaone.pull.enabled" });
    afterCommit(() => enqueue("imports", "ninjaonePull", { force: true }, { removeOnComplete: true }));
  });
}

/** For the health page: only while pulling is on. */
export async function ninjaOneHealth(): Promise<{ status: "ok" | "degraded"; detail?: string }> {
  const s = await loadNinjaOneSettings();
  if (!s.pullEnabled) return { status: "ok", detail: "off" };
  const state = await readState<PullState>(PULL_STATE_KEY);
  if (state?.lastError) return { status: "degraded", detail: `last pull failed: ${state.lastError}` };
  const ok = state?.lastSuccessAt ? Date.parse(state.lastSuccessAt) : 0;
  const staleAfter = (s.pullMinutes * 3 + 10) * 60_000;
  if (!ok) return { status: "ok", detail: "waiting for the first pull" };
  return Date.now() - ok > staleAfter
    ? { status: "degraded", detail: `no pull since ${new Date(ok).toISOString()}` }
    : { status: "ok", detail: `last pull ${new Date(ok).toISOString()}` };
}

// ── The ticket page

/** "NinjaOne #1234" for a ticket brought over, with the link to it in NinjaOne (IT staff only). */
export async function ninjaOneSourceOf(
  actor: Actor,
  ticketId: string,
): Promise<{ number: string; url?: string } | undefined> {
  if (!can(actor, "tickets.work")) return undefined;
  const ref = await db.externalRef.findFirst({
    where: { system: NINJAONE, externalType: "ticket", entityType: "ticket", entityId: ticketId },
    select: { externalId: true },
  });
  if (!ref) return undefined;
  const url = await getSettingFresh("ninjaone.url");
  return { number: ref.externalId, url: url ? ninjaOneTicketUrl(url, ref.externalId) : undefined };
}
