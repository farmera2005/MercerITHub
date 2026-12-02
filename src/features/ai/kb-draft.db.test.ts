import { beforeEach, describe, expect, it, vi } from "vitest";
import { personActor, turnAiOn, withAiStandin } from "../../../tests/ai";
import { testActor } from "../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { bootstrap } from "../../../scripts/bootstrap";
import type { PMDoc } from "@/features/docs/content/types";
import { savePage } from "@/features/docs/service/revisions";
import { createBook, createPage } from "@/features/docs/service/structure";
import { addComment, changeStatus, createTicket } from "@/features/tickets/service/tickets";
import type { Actor } from "@/server/actor";
import { db } from "@/server/db";
import { BadRequestError, ForbiddenError } from "@/server/errors";
import { reindexAll } from "./indexing";
import { AI_TAG, draftKbArticle, kbDraftOptions } from "./kb-draft";
import { onTicketCreated } from "./tickets";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

/** "Draft KB article" (PLAN.md §12.2) against the AI stand-in. */
const ai = withAiStandin(4762);
let requester: Actor;
let agent: Actor;
const html = (t: string) => `<p>${t}</p>`;

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  await turnAiOn();
  const r = await db.user.create({ data: { email: "riley@ithub.test", name: "Riley" } });
  const a = await db.user.create({ data: { email: "alex@ithub.test", name: "Alex", roles: ["AGENT"] } });
  requester = personActor(r.id, []);
  agent = personActor(a.id, ["AGENT"]);
  await ai.reset();
});

/** A Printers book with a page about label jams, and a resolved ticket about the same. */
async function scenario() {
  const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "infrastructure" } });
  const book = await createBook(testActor(["AGENT"]), { name: "Printers", shelfIds: [shelf.id] });
  const page = await createPage(testActor(["AGENT"]), { bookId: book.id, title: "Zebra label jams" });
  const content: PMDoc = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "z1" },
        content: [{ type: "text", text: "Zebra printer label jams: open the cover and clear the backing." }],
      },
    ],
  };
  await savePage(testActor(["KNOWLEDGE_MANAGER"]), {
    pageId: page.id,
    title: "Zebra label jams",
    content,
    editorMode: "WYSIWYG",
    submit: false,
  });
  await reindexAll();
  const t = await createTicket(requester, {
    type: "INCIDENT",
    title: "Zebra label printer jams",
    descriptionHtml: html("Labels jam in the zebra printer at the scale house."),
    urgency: "MEDIUM",
  });
  await onTicketCreated(t.id);
  await addComment(agent, {
    ticketId: t.id,
    bodyHtml: html("Vendor support PIN is 4471."),
    visibility: "INTERNAL",
    doNotSendToAi: true,
  });
  return { book, page, t };
}

const resolve = (id: string) =>
  changeStatus(agent, {
    id,
    status: "RESOLVED",
    resolutionCode: "Fixed",
    resolutionNotes: "Cleared the backing paper under the cover and recalibrated.",
  });

describe("Draft KB article", () => {
  it("is offered on resolved tickets only, suggesting the most related page's book", async () => {
    const { book, t } = await scenario();
    expect(await kbDraftOptions(agent, t.id)).toBeNull();
    await resolve(t.id);
    const o = (await kbDraftOptions(agent, t.id))!;
    expect(o.books.map((b) => b.id)).toContain(book.id);
    expect(o.suggestedBookId).toBe(book.id);
    await expect(kbDraftOptions(requester, t.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("refuses an open ticket", async () => {
    const { book, t } = await scenario();
    await expect(draftKbArticle(agent, { ticketId: t.id, bookId: book.id })).rejects.toBeInstanceOf(BadRequestError);
  });

  it("creates a Known Error page for review, tagged and linked to the ticket, even for an Admin", async () => {
    const { book, t } = await scenario();
    await resolve(t.id);
    const admin = personActor(
      (await db.user.create({ data: { email: "ada@ithub.test", name: "Ada", roles: ["ADMIN"] } })).id,
      ["ADMIN"],
    );
    const r = await draftKbArticle(admin, { ticketId: t.id, bookId: book.id });
    expect(r.url).toMatch(/^\/books\/printers\/page\//);

    const page = await db.page.findUniqueOrThrow({
      where: { id: r.pageId },
      include: { pendingRevision: true, taggings: { include: { tag: true } } },
    });
    // Admins publish directly, but an AI draft always goes to review.
    expect(page.status).toBe("IN_REVIEW");
    expect(page.publishedRevisionId).toBeNull();
    expect(page.pendingRevision!.state).toBe("IN_REVIEW");
    const text = page.pendingRevision!.text;
    for (const h of ["Symptoms", "Cause", "Workaround", "Resolution", "Applies to"]) expect(text).toContain(h);
    expect(text).toContain(`AI-generated draft from ticket ${"INC-"}`);
    expect(page.taggings.map((x) => x.tag.name)).toContain(AI_TAG);
    expect(await db.ticketPageLink.count({ where: { ticketId: t.id, pageId: r.pageId } })).toBe(1);
    expect(await db.aiSuggestion.count({ where: { ticketId: t.id, feature: "KB_DRAFT" } })).toBe(1);
    expect(await db.aiCallLog.count({ where: { feature: "KB_DRAFT", promptVersion: "kb-1" } })).toBe(1);

    const body = await ai.sent();
    expect(body).toContain("Cleared the backing paper");
    expect(body).not.toContain("4471");

    // It shows as made from this ticket.
    expect((await kbDraftOptions(agent, t.id))!.drafts.map((d) => d.pageId)).toContain(r.pageId);
  });

  it("needs permission to add pages to the book", async () => {
    const { t } = await scenario();
    await resolve(t.id);
    const restricted = await db.book.create({ data: { name: "Locked", slug: "locked" } });
    await expect(draftKbArticle(agent, { ticketId: t.id, bookId: restricted.id })).rejects.toThrow();
    expect(await db.page.count({ where: { bookId: restricted.id } })).toBe(0);
  });
});
