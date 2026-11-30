/**
 * Builds the search benchmark database: <DATABASE_URL db>_perf (or PERF_DATABASE_URL), recreated
 * from migrations, bootstrapped, then filled with 2,000 published pages of ~30 blocks each,
 * through the real services (so page_blocks, permissions and audit are exactly as in production).
 *
 *   pnpm seed:perf          then   pnpm bench:search
 *
 * Layout: 20 books × 4 chapters × 25 pages across the seed shelves. Books 1-4 are restricted to
 * the "Perf Plant Ops" group (plus Knowledge Managers); every 40th page is Knowledge Managers only.
 */
import "dotenv/config";
import { execFileSync } from "node:child_process";
import pg from "pg";
import { systemActor } from "@/server/actor";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { setOverrides } from "@/features/docs/permissions";
import { setTags } from "@/features/docs/service/metadata";
import { savePage } from "@/features/docs/service/revisions";
import { createBook, createChapter, createPage } from "@/features/docs/service/structure";
import { bootstrap } from "./bootstrap";
import { generatePage, rng, SITES, SYSTEMS } from "./lib/doc-gen";
import { PERF_GROUP, perfDatabaseUrl } from "./seed-perf-config";

const BOOKS = 20;
const CHAPTERS = 4;
const PAGES_PER_CHAPTER = 25;

async function recreateDatabase(url: string) {
  const name = new URL(url).pathname.slice(1);
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await client.query(`CREATE DATABASE "${name}"`);
  await client.end();
  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });
}

async function main() {
  const url = perfDatabaseUrl();
  process.env.DATABASE_URL = url; // before the first db use (config() is read lazily)
  const started = Date.now();
  await recreateDatabase(url);
  await bootstrap();

  const actor = systemActor();
  const shelves = await db.shelf.findMany({ where: { slug: { not: "employee-help" } }, orderBy: { name: "asc" } });
  const group = await db.group.create({ data: { name: PERF_GROUP, source: "MANUAL" } });
  const km = { principalType: "ROLE" as const, role: "KNOWLEDGE_MANAGER" as const };
  const full = { view: true, create: true, update: true, delete: true };

  let made = 0;
  for (let b = 0; b < BOOKS; b++) {
    const system = SYSTEMS[b % SYSTEMS.length]!;
    const book = await createBook(actor, {
      name: `${system} handbook`,
      description: `Everything about ${system} at Mercer Landmark sites.`,
      shelfIds: [shelves[b % shelves.length]!.id],
    });
    await setTags(actor, {
      entity: { type: "BOOK", id: book.id },
      tags: [
        { name: "system", value: system },
        { name: "site", value: SITES[b % SITES.length]! },
      ],
    });
    if (b < 4) {
      await setOverrides(actor, {
        entity: { type: "BOOK", id: book.id },
        grants: [
          { ...km, ...full },
          { principalType: "GROUP", groupId: group.id, view: true, create: false, update: false, delete: false },
        ],
      });
    }
    const chapters = [];
    for (let c = 0; c < CHAPTERS; c++) {
      chapters.push(await createChapter(actor, { bookId: book.id, name: `${system} part ${c + 1}` }));
    }
    // Chapters in parallel (pages within a chapter in order, so sort order stays stable).
    await Promise.all(
      chapters.map(async (chapter, c) => {
        const local = rng(20261130 + b * 100 + c);
        for (let p = 0; p < PAGES_PER_CHAPTER; p++) {
          const gen = generatePage(local, 30);
          const n = b * CHAPTERS * PAGES_PER_CHAPTER + c * PAGES_PER_CHAPTER + p + 1;
          const title = `${gen.title} #${n}`;
          const page = await createPage(actor, { bookId: book.id, chapterId: chapter.id, title });
          await savePage(actor, { pageId: page.id, title, content: gen.doc, editorMode: "WYSIWYG", submit: false });
          if (n % 40 === 0) {
            await setOverrides(actor, { entity: { type: "PAGE", id: page.id }, grants: [{ ...km, ...full }] });
          }
          made++;
        }
      }),
    );
    logger.info({ books: b + 1, pages: made, s: Math.round((Date.now() - started) / 1000) }, "perf seed progress");
  }
  const blocks = await db.pageBlock.count();
  logger.info({ pages: made, blocks, s: Math.round((Date.now() - started) / 1000) }, "perf seed complete");
  await db.$executeRawUnsafe("ANALYZE");
}

main()
  .then(() => db.$disconnect())
  .catch(async (err) => {
    logger.fatal({ err }, "perf seed failed");
    await db.$disconnect();
    process.exit(1);
  });
