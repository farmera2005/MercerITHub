/**
 * BookStack import from the command line (same importer and report as Admin → Imports).
 *
 *   pnpm import:bookstack --url https://docs.example.com [--dry-run] [--rpm 150]
 *
 * The API token comes from --token-id / --token-secret, BOOKSTACK_TOKEN_ID / BOOKSTACK_TOKEN_SECRET,
 * or the worker's Docker secrets (bookstack_token_id / bookstack_token_secret). It's used in
 * memory only. In the containers:
 *   docker compose run --rm worker node dist/scripts/import-bookstack.mjs --url … --dry-run
 * Images and files are queued for the virus scanner, so the worker must be running.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { systemActor } from "@/server/actor";
import { db } from "@/server/db";
import { closeQueues } from "@/server/queue";
import type { ImportReport } from "@/features/integrations/bookstack/importer";
import { runBookStackImportJob, startBookStackImport } from "@/features/integrations/bookstack/jobs";

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    "token-id": { type: "string" },
    "token-secret": { type: "string" },
    "dry-run": { type: "boolean", default: false },
    rpm: { type: "string", default: "150" },
  },
});

const out = (line = "") => process.stdout.write(`${line}\n`);

/** A Docker secret's value, or undefined when the file is missing or empty. */
function secret(name: string): string | undefined {
  try {
    return readFileSync(`/run/secrets/${name}`, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

async function main() {
  const tokenId = values["token-id"] ?? process.env.BOOKSTACK_TOKEN_ID ?? secret("bookstack_token_id");
  const tokenSecret = values["token-secret"] ?? process.env.BOOKSTACK_TOKEN_SECRET ?? secret("bookstack_token_secret");
  if (!values.url || !tokenId || !tokenSecret) {
    out(
      "Usage: pnpm import:bookstack --url <BookStack URL> [--dry-run]  (token in BOOKSTACK_TOKEN_ID / BOOKSTACK_TOKEN_SECRET)",
    );
    return 2;
  }
  const actor = systemActor("bookstackImport");
  const job = await startBookStackImport(
    actor,
    { baseUrl: values.url, tokenId, tokenSecret, dryRun: values["dry-run"] },
    { inline: true },
  );
  out(`${values["dry-run"] ? "Dry run" : "Import"} ${job.id} from ${values.url}`);
  const report = (await runBookStackImportJob(job.id, {
    tokenId,
    tokenSecret,
    perMinute: Number(values.rpm),
  })) as ImportReport;
  out();
  out(
    `${"".padEnd(12)}${"created".padStart(9)}${"updated".padStart(9)}${"unchanged".padStart(11)}${"failed".padStart(8)}`,
  );
  for (const [k, c] of Object.entries(report.counts)) {
    out(
      `${k.padEnd(12)}${String(c.created).padStart(9)}${String(c.updated).padStart(9)}${String(c.unchanged).padStart(11)}${String(c.failed).padStart(8)}`,
    );
  }
  out();
  for (const n of report.notes) out(`Note: ${n}`);
  for (const w of report.warnings) out(`Warning: ${w.source ? `${w.source}: ` : ""}${w.message}`);
  for (const l of report.unresolvedLinks) out(`Unresolved link: ${l.page}: ${l.href}`);
  for (const m of report.missingInSource) out(`Gone from BookStack: ${m.type} ${m.name}`);
  out();
  out(`Full report: Admin → Imports → ${job.id}`);
  return 0;
}

main()
  .then(async (code) => {
    await closeQueues();
    await db.$disconnect();
    process.exit(code);
  })
  .catch(async (err) => {
    process.stderr.write(`Import failed: ${(err as Error).message}\n`);
    await closeQueues().catch(() => undefined);
    await db.$disconnect();
    process.exit(1);
  });
