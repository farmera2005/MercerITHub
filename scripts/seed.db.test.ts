import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureSystemUsers, resetDb } from "../tests/db";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { loadActor } from "@/server/load-actor";
import { visibleIds } from "@/server/authz";
import { searchDocs } from "@/features/docs/search/service";
import { SearchInput } from "@/features/docs/search/parse";
import { staleReport } from "@/features/docs/service/metadata";
import { DEMO_BOOKS, DEMO_PAGE_COUNT } from "./lib/demo-content";
import { GUIDE_PAGES, GUIDES_BOOK } from "./lib/guides";
import { seedDemo } from "./seed";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

describe("pnpm db:seed (demo data)", () => {
  let filesRoot: string;
  beforeAll(async () => {
    filesRoot = await mkdtemp(join(tmpdir(), "ithub-seed-"));
    process.env.FILES_ROOT = filesRoot;
    resetConfigForTests();
    await resetDb();
    await ensureSystemUsers();
    await seedDemo();
  }, 120_000);
  afterAll(() => rm(filesRoot, { recursive: true, force: true }));

  it("loads 13 books and about 60 published pages across the 7 shelves", async () => {
    expect(DEMO_BOOKS).toHaveLength(13);
    expect(DEMO_PAGE_COUNT).toBeGreaterThanOrEqual(55);
    // Plus the "Using IT Hub" guides every install gets, and the demo problem's Known error page.
    expect(await db.book.count()).toBe(13 + 2);
    expect(await db.page.count({ where: { status: "PUBLISHED" } })).toBe(DEMO_PAGE_COUNT + GUIDE_PAGES.length + 1);
    expect(await db.shelf.count({ where: { books: { some: {} } } })).toBe(7);
    expect(await db.site.count()).toBe(6);
  });

  it("is realistic to work with: owners, overdue reviews, tags, Sensitive, include, files, a review", async () => {
    const km = (await loadActor((await db.user.findUniqueOrThrow({ where: { email: "km@ithub.test" } })).id))!;
    const stale = await staleReport(km);
    expect(stale.filter((r) => r.status === "overdue").length).toBeGreaterThanOrEqual(3);
    expect(await db.page.count({ where: { isSensitive: true } })).toBe(2);
    expect(await db.tagging.count()).toBeGreaterThan(60);
    expect(await db.pageRevision.count({ where: { html: { contains: "data-include=" } } })).toBe(1);
    expect(await db.attachment.count()).toBe(2);
    expect(await db.pageRevision.count({ where: { state: "IN_REVIEW" } })).toBe(1);
    expect(await db.pageFeedback.count()).toBe(2);
    const hits = await searchDocs(km, SearchInput.parse({ q: "blank weights" }));
    expect(hits.results[0]?.title).toBe("Known error: tickets print blank weights");
  });

  it("keeps the security book to Knowledge Managers and the IT-Security group", async () => {
    const id = async (email: string) => (await db.user.findUniqueOrThrow({ where: { email } })).id;
    const book = await db.book.findFirstOrThrow({ where: { name: "Security operations" } });
    const agent = (await loadActor(await id("agent@ithub.test")))!;
    const sam = (await loadActor(await id("secagent@ithub.test")))!;
    const requester = (await loadActor(await id("requester@ithub.test")))!;
    expect((await visibleIds(agent, "BOOK")).has(book.id)).toBe(false);
    expect((await visibleIds(sam, "BOOK")).has(book.id)).toBe(true);
    expect((await visibleIds(requester, "BOOK")).size).toBe(3); // Employee Help books only (with the guides)
  });

  it("runs once", async () => {
    const before = await db.page.count();
    await seedDemo();
    expect(await db.page.count()).toBe(before);
  });

  it("has demo tickets of every status and channel, with SLA history, approvals and checklists", async () => {
    const tickets = await db.ticket.findMany({
      select: { status: true, channel: true, type: true, isMajorIncident: true, csatScore: true },
    });
    expect(tickets.length).toBeGreaterThanOrEqual(14);
    const statuses = new Set(tickets.map((t) => t.status));
    for (const s of [
      "NEW",
      "ASSIGNED",
      "IN_PROGRESS",
      "PENDING",
      "RESOLVED",
      "CLOSED",
      "AWAITING_APPROVAL",
      "FULFILLING",
      "FULFILLED",
      "REJECTED",
    ])
      expect(statuses, s).toContain(s);
    expect(new Set(tickets.map((t) => t.channel))).toEqual(new Set(["PORTAL", "EMAIL", "PHONE", "WALK_UP"]));
    expect(tickets.some((t) => t.isMajorIncident)).toBe(true);
    expect(tickets.some((t) => t.csatScore === 5)).toBe(true);
    expect(await db.slaEvent.count({ where: { event: "PAUSED" } })).toBeGreaterThan(0);
    expect(await db.slaEvent.count({ where: { event: "BREACHED" } })).toBeGreaterThan(0);
    expect(await db.approval.count({ where: { status: "PENDING" } })).toBeGreaterThan(0);
    expect(await db.ticketTask.count({ where: { isDone: true } })).toBeGreaterThan(0);
    expect(await db.ticketTask.count({ where: { isDone: false } })).toBeGreaterThan(0);
    expect(await db.ticket.count({ where: { mergedIntoId: { not: null } } })).toBe(1);
    expect(
      await db.ticketPageLink.count({ where: { ticket: { type: { in: ["INCIDENT", "SERVICE_REQUEST"] } } } }),
    ).toBe(
      2, // the cited KB page, and the VPN incident's Known error page
    );
  });

  it("has problems, changes across the calendar, Standard templates, a blackout window and Teams' people", async () => {
    const problems = await db.ticket.findMany({ where: { type: "PROBLEM" }, include: { problemDetails: true } });
    expect(problems.map((p) => p.status).sort()).toEqual(["INVESTIGATING", "KNOWN_ERROR", "RESOLVED"]);
    const known = problems.find((p) => p.status === "KNOWN_ERROR")!;
    const page = await db.page.findUniqueOrThrow({
      where: { id: known.problemDetails!.knownErrorPageId! },
      include: { book: true },
    });
    expect(page).toMatchObject({ status: "PUBLISHED", book: { name: "Known errors" } });

    const changes = await db.ticket.findMany({ where: { type: "CHANGE" }, include: { changeDetails: true } });
    expect(new Set(changes.map((c) => c.status))).toEqual(
      new Set(["CLOSED", "BACKED_OUT", "REVIEW", "SCHEDULED", "AWAITING_APPROVAL", "DRAFT"]),
    );
    expect(new Set(changes.map((c) => c.changeDetails!.changeType))).toEqual(
      new Set(["NORMAL", "STANDARD", "EMERGENCY"]),
    );
    const starts = changes.flatMap((c) => (c.changeDetails!.plannedStart ? [c.changeDetails!.plannedStart] : []));
    expect(starts.some((d) => d.getTime() < Date.now())).toBe(true);
    expect(starts.some((d) => d.getTime() > Date.now())).toBe(true);
    expect(await db.approval.count({ where: { ticket: { type: "CHANGE" }, decidedVia: "PORTAL" } })).toBe(5);
    expect(await db.standardChangeTemplate.count()).toBe(3);
    expect(await db.blackoutWindow.count({ where: { blocking: true } })).toBe(1);
    expect(await db.ticket.count({ where: { type: "INCIDENT", status: "PENDING", pendingReason: "CHANGE" } })).toBe(1);

    // Teams stays off; the stand-in's people and channels are there for when it's turned on.
    expect(await db.teamsConversationRef.count({ where: { userId: { not: null } } })).toBe(4);
    expect(await db.teamsConversationRef.count({ where: { channelKey: { not: null } } })).toBe(4);
    expect(await db.setting.findUnique({ where: { key: "teams.enabled" } })).toBeNull();
    expect((await db.setting.findUniqueOrThrow({ where: { key: "teams.itChannel" } })).value).toBe(
      "19:it-alerts@thread.tacv2",
    );
  });

  it("loads the tickets once, also into a demo install from before Phase 2", async () => {
    const before = await db.ticket.count();
    await seedDemo();
    expect(await db.ticket.count()).toBe(before);
  });

  it("has the IT Hub guides in Employee Help, published, for everyone", async () => {
    const requester = (await loadActor(
      (await db.user.findUniqueOrThrow({ where: { email: "requester@ithub.test" } })).id,
    ))!;
    const book = await db.book.findFirstOrThrow({ where: { name: GUIDES_BOOK.name }, include: { pages: true } });
    expect(book.pages.map((x) => x.title).sort()).toEqual(GUIDE_PAGES.map((g) => g.title).sort());
    expect(book.pages.every((x) => x.status === "PUBLISHED")).toBe(true);
    expect((await visibleIds(requester, "BOOK")).has(book.id)).toBe(true);
  });
});
