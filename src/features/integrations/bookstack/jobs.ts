import "server-only";
import { z } from "zod";
import type { Actor } from "@/server/actor";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan } from "@/server/authz";
import { decrypt, encrypt } from "@/server/crypto";
import type { ImportKind } from "@/generated/prisma/enums";
import { db } from "@/server/db";
import { ConflictError, NotFoundError } from "@/server/errors";
import { logger } from "@/server/logger";
import { afterCommit, mutate } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { BookStackClient } from "./client";
import { importFromBookStack, type ImportReport } from "./importer";

export const StartBookStackImportInput = z.object({
  baseUrl: z.url("Enter BookStack's address, e.g. https://docs.example.com").max(300),
  tokenId: z.string().trim().min(8, "Token ID looks too short.").max(200),
  tokenSecret: z.string().trim().min(8, "Token secret looks too short.").max(200),
  dryRun: z.boolean().default(true),
});

interface Credentials {
  tokenId: string;
  tokenSecret: string;
}

/** What the job stores: progress while running, the report when done (never credentials). */
export interface ImportJobStats {
  progress?: { phase: string; done: number; total: number };
  counts?: ImportReport["counts"];
  requests?: number;
}
export type ImportJobDetails = Pick<
  ImportReport,
  "warnings" | "unresolvedLinks" | "missingInSource" | "notes" | "source"
>;

/** Queues a BookStack import. The API token is stored encrypted on the job and wiped when it ends. */
export async function startBookStackImport(
  actor: Actor,
  input: z.output<typeof StartBookStackImportInput>,
  opts: { inline?: boolean } = {},
) {
  assertCan(actor, "admin.imports");
  const running = await db.importJob.findFirst({ where: { kind: "BOOKSTACK", status: { in: ["QUEUED", "RUNNING"] } } });
  if (running) throw new ConflictError("An import is already running. Wait for it to finish.");
  const baseUrl = input.baseUrl.replace(/\/+$/, "");
  return mutate(actor, async (tx) => {
    const job = await tx.importJob.create({
      data: {
        kind: "BOOKSTACK",
        dryRun: input.dryRun,
        options: { baseUrl },
        // The CLI runs the job itself and passes the token in memory: nothing to store.
        credentialsEnc: opts.inline
          ? null
          : encrypt(JSON.stringify({ tokenId: input.tokenId, tokenSecret: input.tokenSecret } satisfies Credentials)),
        startedById: actor.userId,
      },
    });
    await audit(tx, {
      action: "import.bookstack.start",
      entityType: "import_job",
      entityId: job.id,
      after: { baseUrl, dryRun: input.dryRun },
    });
    // One attempt: a failed import is reported, then started again by a person (re-runs are safe).
    if (!opts.inline) afterCommit(() => enqueue("imports", "bookstack", { importJobId: job.id }, { attempts: 1 }));
    return job;
  });
}

/** Runs an import job (worker, or the CLI with credentials passed in). */
export async function runBookStackImportJob(importJobId: string, direct?: Credentials & { perMinute?: number }) {
  const job = await db.importJob.findUnique({ where: { id: importJobId } });
  if (!job) throw new NotFoundError();
  if (job.status !== "QUEUED") return { skipped: true };
  const { baseUrl } = job.options as { baseUrl: string };
  let creds: Credentials;
  try {
    creds = direct ?? (JSON.parse(decrypt(job.credentialsEnc ?? "")) as Credentials);
  } catch {
    await finish(job.id, "FAILED", { error: "The import's credentials couldn't be read. Start it again." });
    return { failed: true };
  }
  // Progress is bookkeeping for the Imports page (like a page view), so it isn't audited.
  await db.importJob.update({ where: { id: job.id }, data: { status: "RUNNING", startedAt: new Date() } });
  let lastWrite = 0;
  const client = new BookStackClient({
    baseUrl,
    ...creds,
    perMinute: direct?.perMinute ?? Number(process.env.BOOKSTACK_REQUESTS_PER_MINUTE ?? 150),
  });
  try {
    const report = await importFromBookStack(client, {
      dryRun: job.dryRun,
      onProgress: async (progress) => {
        if (Date.now() - lastWrite < 1500 && progress.phase !== "Done") return;
        lastWrite = Date.now();
        await db.importJob.update({ where: { id: job.id }, data: { stats: { progress } satisfies ImportJobStats } });
      },
    });
    const { counts, requests, ...rest } = report;
    await finish(job.id, "SUCCEEDED", {
      stats: { counts, requests } satisfies ImportJobStats,
      warnings: {
        warnings: rest.warnings,
        unresolvedLinks: rest.unresolvedLinks,
        missingInSource: rest.missingInSource,
        notes: rest.notes,
        source: rest.source,
      } satisfies ImportJobDetails,
    });
    return report;
  } catch (err) {
    logger.error({ err, importJobId }, "bookstack import failed");
    await finish(job.id, "FAILED", { error: (err as Error).message.slice(0, 500) });
    throw err;
  }
}

async function finish(
  id: string,
  status: "SUCCEEDED" | "FAILED",
  data: { stats?: object; warnings?: object; error?: string },
) {
  await mutate(systemActor("bookstackImport"), async (tx) => {
    await tx.importJob.update({
      where: { id },
      data: { status, finishedAt: new Date(), credentialsEnc: null, ...data },
    });
    await audit(tx, {
      action: status === "SUCCEEDED" ? "import.bookstack.finish" : "import.bookstack.failed",
      entityType: "import_job",
      entityId: id,
      after: { status, error: data.error },
    });
  });
}

export async function listImportJobs(actor: Actor, kind: ImportKind = "BOOKSTACK") {
  assertCan(actor, "admin.imports");
  return db.importJob.findMany({
    where: { kind },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      status: true,
      dryRun: true,
      options: true,
      stats: true,
      error: true,
      createdAt: true,
      startedAt: true,
      finishedAt: true,
      startedBy: { select: { name: true } },
    },
  });
}

/** Any kind of import job (BookStack or NinjaOne), without its stored credentials. */
export async function getImportJob(actor: Actor, id: string) {
  assertCan(actor, "admin.imports");
  const job = await db.importJob.findFirst({
    where: { id },
    include: { startedBy: { select: { name: true } } },
  });
  if (!job) throw new NotFoundError();
  const { credentialsEnc: _secret, ...safe } = job;
  return safe;
}
