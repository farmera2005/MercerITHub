/**
 * Demo data (`pnpm db:seed`, also `prisma db seed`): bootstrap, placeholder sites, the dev users
 * from the Entra stand-in, the IT-Security group, and 13 books / ~60 realistic pages with owners,
 * review dates (some overdue), tags, Sensitive pages, a restricted book, an include, an image and
 * a file attachment, feedback, and one edit waiting for review. Then the demo tickets, AI data,
 * problems and changes, and the Teams stand-in's people and channels (scripts/lib/demo-*.ts).
 *
 * Runs once (system_state "seed.demo"); refuses to run with NODE_ENV=production unless --force.
 * Uploaded files are queued for the virus scanner, so run the worker to see them.
 */
import "dotenv/config";
import { deflateSync } from "node:zlib";
import { USERS } from "../docker/dev/oidc/users.mjs";
import type { Role } from "@/generated/prisma/enums";
import type { PMDoc, PMNode } from "@/features/docs/content/types";
import { rolesFromAppRoles } from "@/features/integrations/entra/claims";
import { setOverrides } from "@/features/docs/permissions";
import { uploadAttachment } from "@/features/docs/service/attachments";
import { setPageMeta, setTags, submitFeedback } from "@/features/docs/service/metadata";
import { savePage } from "@/features/docs/service/revisions";
import { createBook, createChapter, createPage } from "@/features/docs/service/structure";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { loadActor } from "@/server/load-actor";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import { closeQueues } from "@/server/queue";
import { bootstrap } from "./bootstrap";
import { seedDemoItil } from "./lib/demo-itil";
import { seedDemoTickets } from "./lib/demo-tickets";
import { seedGuidesOnce } from "./lib/guides";
import { seedDemoAi } from "./lib/demo-ai";
import { DEMO_BOOKS, DEMO_INCLUDE, DEMO_SITES, type DemoPage } from "./lib/demo-content";
import { isMainScript } from "./lib/is-main";

const MARKER = "seed.demo";
const day = 86400_000;

/** A small PNG (solid colour with a border), so the demo has a real image to scan and serve. */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8); // bit depth
  ihdr.writeUInt8(2, 9); // RGB
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      const edge = x < 3 || y < 3 || x >= width - 3 || y >= height - 3;
      row.set(edge ? [40, 40, 40] : rgb, 1 + x * 3);
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function upsertUsers(): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  await mutate(systemActor(), async (tx) => {
    for (const [email, u] of Object.entries(USERS)) {
      if ("tid" in u || "acct" in u) continue; // the guest and the other-tenant user stay out
      const roles = rolesFromAppRoles(u.roles) as Role[];
      const row = await tx.user.upsert({
        where: { email },
        create: { email, name: u.name, kind: "ENTRA", entraObjectId: u.oid, roles, emailVerified: true },
        update: { name: u.name, roles },
      });
      ids[email] = row.id;
    }
    await audit(tx, { action: "seed.users", entityType: "user", after: { count: Object.keys(ids).length } });
  });
  return ids;
}

export async function seedDemo() {
  await bootstrap();
  if (await db.systemState.findUnique({ where: { key: MARKER } })) {
    logger.info("demo docs already loaded");
    // An install seeded before Phase 2 (or 4) gets the guides, demo tickets, problems and changes now.
    await seedGuidesOnce();
    await seedDemoTickets();
    await seedDemoItil();
    return;
  }

  // Sites (placeholders, decision: real sites are maintained in Settings)
  await mutate(systemActor(), async (tx) => {
    for (const s of DEMO_SITES) {
      const division = await tx.division.findUnique({ where: { name: s.division } });
      await tx.site.upsert({
        where: { name: s.name },
        create: { name: s.name, code: s.code, address: s.address, divisionId: division?.id },
        update: {},
      });
    }
    await audit(tx, { action: "seed.sites", entityType: "site", after: { count: DEMO_SITES.length } });
  });

  const userIds = await upsertUsers();
  const km = (await loadActor(userIds["km@ithub.test"]!))!;
  const agent = (await loadActor(userIds["agent@ithub.test"]!))!;
  const requester = (await loadActor(userIds["requester@ithub.test"]!))!;

  // The security group (from Entra in production) with Sam Security in it.
  const group = await mutate(systemActor(), async (tx) => {
    const g = await tx.group.upsert({
      where: { entraObjectId: "c0000000-0000-4000-8000-000000000001" },
      create: { name: "IT-Security", source: "ENTRA", entraObjectId: "c0000000-0000-4000-8000-000000000001" },
      update: {},
    });
    await tx.groupMember.upsert({
      where: { groupId_userId: { groupId: g.id, userId: userIds["secagent@ithub.test"]! } },
      create: { groupId: g.id, userId: userIds["secagent@ithub.test"]! },
      update: {},
    });
    await audit(tx, { action: "seed.groups", entityType: "group", entityId: g.id });
    return g;
  });

  const shelves = new Map((await db.shelf.findMany()).map((s) => [s.slug, s]));
  const pageIds = new Map<string, string>();
  const owners = { km: userIds["km@ithub.test"]!, agent: userIds["agent@ithub.test"]! };
  const tags = (t?: Array<[string, string]>) => (t ?? []).map(([name, value]) => ({ name, value }));

  async function addPage(bookId: string, chapterId: string | null, pg: DemoPage) {
    const page = await createPage(km, { bookId, chapterId, title: pg.title });
    await savePage(km, { pageId: page.id, title: pg.title, content: pg.doc, editorMode: "WYSIWYG", submit: false });
    if (pg.tags?.length) await setTags(km, { entity: { type: "PAGE", id: page.id }, tags: tags(pg.tags) });
    await setPageMeta(km, {
      pageId: page.id,
      ownerId: owners[pg.owner ?? "km"],
      reviewDueAt: new Date(Date.now() + (pg.reviewInDays ?? 180) * day),
      ...(pg.sensitive ? { isSensitive: true } : {}),
    });
    pageIds.set(pg.title, page.id);
  }

  for (const b of DEMO_BOOKS) {
    const shelf = shelves.get(b.shelf);
    if (!shelf) throw new Error(`No seed shelf "${b.shelf}"`);
    const book = await createBook(km, { name: b.name, description: b.description, shelfIds: [shelf.id] });
    if (b.tags?.length) await setTags(km, { entity: { type: "BOOK", id: book.id }, tags: tags(b.tags) });
    if (b.restrictToGroup) {
      await setOverrides(km, {
        entity: { type: "BOOK", id: book.id },
        grants: [
          { principalType: "ROLE", role: "KNOWLEDGE_MANAGER", view: true, create: true, update: true, delete: true },
          { principalType: "GROUP", groupId: group.id, view: true, create: true, update: true, delete: false },
        ],
      });
    }
    for (const pg of b.pages ?? []) await addPage(book.id, null, pg);
    for (const c of b.chapters ?? []) {
      const chapter = await createChapter(km, { bookId: book.id, name: c.name });
      for (const pg of c.pages) await addPage(book.id, chapter.id, pg);
    }
    logger.info({ book: b.name }, "seeded book");
  }

  // An include: the escalation table from "IT on-call and escalation" inside the outage runbook.
  const fromId = pageIds.get(DEMO_INCLUDE.from)!;
  const intoId = pageIds.get(DEMO_INCLUDE.into)!;
  const from = await db.page.findUniqueOrThrow({ where: { id: fromId }, include: { publishedRevision: true } });
  const escalationHeading = (from.publishedRevision!.contentJson as unknown as PMDoc).content.find(
    (n) => n.type === "heading" && n.content?.[0]?.text === "Escalation",
  );
  const into = await db.page.findUniqueOrThrow({ where: { id: intoId }, include: { publishedRevision: true } });
  const intoDoc = into.publishedRevision!.contentJson as unknown as PMDoc;
  await savePage(km, {
    pageId: intoId,
    title: into.title,
    editorMode: "WYSIWYG",
    submit: false,
    summary: "Show the escalation table from the on-call page",
    content: {
      ...intoDoc,
      content: [
        ...intoDoc.content,
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Who to call" }] },
        {
          type: "include",
          attrs: { pageId: fromId, anchor: escalationHeading?.attrs?.id ?? null, label: "Escalation" },
        } as PMNode,
      ],
    },
  });

  // An image and a file attachment (both go through the virus scanner).
  const networkId = pageIds.get("Site network standard")!;
  const image = await uploadAttachment(km, {
    pageId: networkId,
    file: new File([new Uint8Array(png(240, 120, [196, 222, 204]))], "site-network-diagram.png", { type: "image/png" }),
  });
  const network = await db.page.findUniqueOrThrow({ where: { id: networkId }, include: { publishedRevision: true } });
  const networkDoc = network.publishedRevision!.contentJson as unknown as PMDoc;
  await savePage(km, {
    pageId: networkId,
    title: network.title,
    editorMode: "WYSIWYG",
    submit: false,
    summary: "Add the site diagram",
    content: {
      ...networkDoc,
      content: [
        ...networkDoc.content,
        { type: "image", attrs: { src: image.url, alt: "Typical site network" } } as PMNode,
      ],
    },
  });
  await uploadAttachment(km, {
    pageId: pageIds.get("Server naming and IP plan")!,
    file: new File(["range,use\n10.10.0.0/16,Celina\n10.20.0.0/16,Coldwater\n"], "ip-plan.csv", { type: "text/csv" }),
  });

  // Feedback, and an edit waiting for review.
  await submitFeedback(agent, {
    pageId: pageIds.get("Known error: tickets print blank weights")!,
    helpful: false,
    comment: "The paper size is called 'CW Ticket 3.5in' on the new driver.",
  });
  await submitFeedback(requester, { pageId: pageIds.get("Reset your password")!, helpful: true });
  const restartId = pageIds.get("Restart CompuWeigh")!;
  const restart = await db.page.findUniqueOrThrow({ where: { id: restartId }, include: { publishedRevision: true } });
  const restartDoc = restart.publishedRevision!.contentJson as unknown as PMDoc;
  await savePage(agent, {
    pageId: restartId,
    title: restart.title,
    editorMode: "WYSIWYG",
    submit: true,
    summary: "Add the indicator power-cycle tip",
    baseRevisionId: restart.publishedRevisionId,
    content: {
      ...restartDoc,
      content: [
        ...restartDoc.content,
        {
          type: "callout",
          attrs: { variant: "info" },
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "At Coldwater the indicator's power switch is behind the desk, on the left." },
              ],
            },
          ],
        },
      ],
    },
  });

  await mutate(systemActor(), async (tx) => {
    await tx.systemState.create({
      data: { key: MARKER, value: { at: new Date().toISOString(), pages: pageIds.size } },
    });
    // A demo install is set up already (test users, sites): no first-visit page, no wizard.
    await tx.systemState.upsert({
      where: { key: "setup" },
      create: { key: "setup", value: { completedAt: new Date().toISOString(), steps: {} } },
      update: {},
    });
    await tx.systemState.upsert({
      where: { key: "install.owner" },
      create: { key: "install.owner", value: { seeded: true } },
      update: {},
    });
    await audit(tx, { action: "seed.demo", entityType: "system", after: { pages: pageIds.size } });
  });
  logger.info({ books: DEMO_BOOKS.length, pages: pageIds.size }, "demo data loaded");
  await seedGuidesOnce();
  await seedDemoTickets();
  // Before the AI demo turns AI on: the Known error page is made from the problem's fields.
  await seedDemoItil();
  await seedDemoAi(pageIds, owners);
}

async function main() {
  if (process.env.NODE_ENV === "production" && !process.argv.includes("--force")) {
    throw new Error("Refusing to load demo data with NODE_ENV=production (pass --force if you really mean it).");
  }
  await seedDemo();
}

// Run when executed directly (not when imported by tests).
if (isMainScript("seed")) {
  main()
    .then(async () => {
      await closeQueues();
      await db.$disconnect();
    })
    .catch(async (err) => {
      logger.fatal({ err }, "seed failed");
      await closeQueues().catch(() => undefined);
      await db.$disconnect();
      process.exit(1);
    });
}
