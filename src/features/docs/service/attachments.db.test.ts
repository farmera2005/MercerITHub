import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testActor } from "../../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { startFakeClamd, VIRUS_MARKER } from "../../../../tests/fake-clamd.mjs";
import { bootstrap } from "../../../../scripts/bootstrap";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { setSetting } from "@/server/settings";
import { setOverrides } from "../permissions";
import { createBook, createPage } from "./structure";
import {
  deleteAttachment,
  listPageAttachments,
  openForDownload,
  pendingScans,
  purgeDeletedFiles,
  scanAttachment,
  uploadAttachment,
} from "./attachments";

// Jobs are recorded instead of going to Redis; the test runs the scan itself.
const enqueued: Array<{ queue: string; job: string; data: unknown }> = [];
vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async (queue: string, job: string, data: unknown) => {
    enqueued.push({ queue, job, data });
    return "job-id";
  },
}));

const agent = testActor(["AGENT"]);
const km = testActor(["KNOWLEDGE_MANAGER"]);
const requester = testActor([]);

let clamd: { port: number; close: () => void };
let filesRoot: string;

beforeAll(async () => {
  clamd = await startFakeClamd(0);
  filesRoot = await mkdtemp(join(tmpdir(), "ithub-files-"));
  process.env.CLAMAV_HOST = "127.0.0.1";
  process.env.CLAMAV_PORT = String(clamd.port);
  process.env.FILES_ROOT = filesRoot;
  resetConfigForTests();
});

afterAll(async () => {
  clamd.close();
  await rm(filesRoot, { recursive: true, force: true });
});

beforeEach(async () => {
  enqueued.length = 0;
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
});

async function page() {
  const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "network" } });
  const book = await createBook(agent, { name: "Files Book", shelfIds: [shelf.id] });
  return createPage(agent, { bookId: book.id, title: "Files Page" });
}

const file = (body: string, name = "notes.txt", type = "text/plain") => new File([body], name, { type });

async function readAll(stream: NodeJS.ReadableStream) {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks).toString();
}

describe("attachments", () => {
  it("uploads, queues a scan, refuses download while pending, then serves the clean file", async () => {
    const p = await page();
    const up = await uploadAttachment(agent, { pageId: p.id, file: file("hello router") });
    expect(up).toMatchObject({ filename: "notes.txt", kind: "FILE", size: 12, scanStatus: "PENDING" });
    expect(enqueued).toEqual([{ queue: "files", job: "scan", data: { attachmentId: up.id } }]);
    expect(await db.auditEvent.count({ where: { action: "attachment.upload", entityId: up.id } })).toBe(1);

    await expect(openForDownload(agent, up.id)).rejects.toMatchObject({ status: 409 });
    expect(await scanAttachment(up.id)).toEqual({ clean: true });
    const { attachment, stream } = await openForDownload(agent, up.id);
    expect(attachment.scanStatus).toBe("CLEAN");
    expect(await readAll(stream)).toBe("hello router");
    expect(await db.auditEvent.count({ where: { action: "attachment.scan.clean" } })).toBe(1);
    expect((await listPageAttachments(agent, p.id)).map((a) => a.filename)).toEqual(["notes.txt"]);
  });

  it("quarantines infected files: moved aside, status INFECTED, audited, never served", async () => {
    const p = await page();
    const up = await uploadAttachment(agent, { pageId: p.id, file: file(`X5O ${VIRUS_MARKER} H+H*`, "bad.exe") });
    const before = await db.attachment.findUniqueOrThrow({ where: { id: up.id } });
    expect(await scanAttachment(up.id)).toEqual({ clean: false, signature: "Eicar-Test-Signature" });
    const a = await db.attachment.findUniqueOrThrow({ where: { id: up.id } });
    expect(a).toMatchObject({ scanStatus: "INFECTED", scanResult: "Eicar-Test-Signature" });
    expect(a.storageKey).toBe(`quarantine/${before.storageKey}`);
    await expect(stat(join(filesRoot, before.storageKey))).rejects.toThrow();
    expect(await readFile(join(filesRoot, a.storageKey), "utf8")).toContain(VIRUS_MARKER);
    expect(await db.auditEvent.count({ where: { action: "attachment.scan.infected", entityId: up.id } })).toBe(1);
    await expect(openForDownload(km, up.id)).rejects.toMatchObject({ status: 410 });
    // Viewers don't see it; editors see it as blocked.
    expect(await listPageAttachments(agent, p.id)).toEqual([]);
    expect((await listPageAttachments(agent, p.id, { includeBlocked: true }))[0]).toMatchObject({
      scanStatus: "INFECTED",
    });
  });

  it("marks a scan ERROR only on the final attempt, and the rescan job finds stuck uploads", async () => {
    const p = await page();
    const up = await uploadAttachment(agent, { pageId: p.id, file: file("x") });
    process.env.CLAMAV_PORT = "1"; // nothing listens there
    resetConfigForTests();
    try {
      await expect(scanAttachment(up.id)).rejects.toThrow();
      expect((await db.attachment.findUniqueOrThrow({ where: { id: up.id } })).scanStatus).toBe("PENDING");
      expect(await pendingScans(new Date(Date.now() + 1000))).toEqual([up.id]);
      await expect(scanAttachment(up.id, { finalAttempt: true })).rejects.toThrow();
      expect((await db.attachment.findUniqueOrThrow({ where: { id: up.id } })).scanStatus).toBe("ERROR");
    } finally {
      process.env.CLAMAV_PORT = String(clamd.port);
      resetConfigForTests();
    }
  });

  it("enforces the upload size setting and cleans up the partial file", async () => {
    const p = await page();
    await setSetting(testActor(["ADMIN"]), "files.maxUploadMb", 1);
    await expect(
      uploadAttachment(agent, { pageId: p.id, file: file("x".repeat(1024 * 1024 + 1), "big.bin") }),
    ).rejects.toMatchObject({ status: 413 });
    expect(await db.attachment.count()).toBe(0);
  });

  it("follows page permissions: upload needs update, download needs view", async () => {
    const p = await page();
    await expect(uploadAttachment(requester, { pageId: p.id, file: file("x") })).rejects.toMatchObject({
      status: 404,
    });
    const up = await uploadAttachment(agent, { pageId: p.id, file: file("secret") });
    await scanAttachment(up.id);
    // Restrict the page to Knowledge Managers: the agent can no longer download.
    await setOverrides(km, {
      entity: { type: "PAGE", id: p.id },
      grants: [
        { principalType: "ROLE", role: "KNOWLEDGE_MANAGER", view: true, create: true, update: true, delete: true },
      ],
    });
    await expect(openForDownload(agent, up.id)).rejects.toMatchObject({ status: 404 });
    expect((await openForDownload(km, up.id)).attachment.id).toBe(up.id);
  });

  it("deletes softly (audited); deleted files are not served", async () => {
    const p = await page();
    const up = await uploadAttachment(agent, { pageId: p.id, file: file("bye") });
    await scanAttachment(up.id);
    await deleteAttachment(agent, up.id);
    await expect(openForDownload(agent, up.id)).rejects.toMatchObject({ status: 404 });
    expect(await db.auditEvent.count({ where: { action: "attachment.delete" } })).toBe(1);
  });

  it("removes files of attachments deleted more than 30 days ago", async () => {
    const p = await page();
    const keep = await uploadAttachment(agent, { pageId: p.id, file: file("recent") });
    const old = await uploadAttachment(agent, { pageId: p.id, file: file("old") });
    await deleteAttachment(agent, keep.id);
    await deleteAttachment(agent, old.id);
    const row = await db.attachment.update({
      where: { id: old.id },
      data: { deletedAt: new Date(Date.now() - 31 * 86400_000) },
    });
    expect(await purgeDeletedFiles()).toEqual({ removed: 1 });
    await expect(stat(join(filesRoot, row.storageKey))).rejects.toThrow();
    expect(await db.attachment.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await db.attachment.findUnique({ where: { id: keep.id } })).not.toBeNull();
  });

  it("only allowlisted image types are images; SVG is a plain file", async () => {
    const p = await page();
    const png = await uploadAttachment(agent, { pageId: p.id, file: file("png", "a.png", "image/png") });
    const svg = await uploadAttachment(agent, { pageId: p.id, file: file("<svg/>", "a.svg", "image/svg+xml") });
    expect(png.kind).toBe("IMAGE");
    expect(svg.kind).toBe("FILE");
  });
});
