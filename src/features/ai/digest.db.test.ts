import { beforeEach, describe, expect, it, vi } from "vitest";
import { personActor, turnAiOn, withAiStandin } from "../../../tests/ai";
import { testActor } from "../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { bootstrap } from "../../../scripts/bootstrap";
import { createBook, createPage } from "@/features/docs/service/structure";
import { createProblem } from "@/features/tickets/service/problems";
import { createTicket } from "@/features/tickets/service/tickets";
import { systemActor, type Actor } from "@/server/actor";
import { db } from "@/server/db";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, writeSetting } from "@/server/settings";
import { buildDigest, digestIsEmpty, sendDigest } from "./digest";
import { onTicketCreated } from "./tickets";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

/** The weekly digest (PLAN.md §12.2). */
withAiStandin(4763);
let requester: Actor;
let km: { id: string };
let agentUser: { id: string };
const html = (t: string) => `<p>${t}</p>`;

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  await turnAiOn();
  const r = await db.user.create({ data: { email: "riley@ithub.test", name: "Riley" } });
  requester = personActor(r.id, []);
  km = await db.user.create({ data: { email: "kim@ithub.test", name: "Kim", roles: ["KNOWLEDGE_MANAGER"] } });
  agentUser = await db.user.create({ data: { email: "alex@ithub.test", name: "Alex", roles: ["AGENT"] } });
});

async function incident(title: string, text: string) {
  const t = await createTicket(requester, { type: "INCIDENT", title, descriptionHtml: html(text), urgency: "MEDIUM" });
  await onTicketCreated(t.id);
  return t;
}

describe("the weekly digest", () => {
  it("is empty with nothing to report, and then nothing is sent", async () => {
    const d = await buildDigest();
    expect(digestIsEmpty(d)).toBe(true);
    expect(await sendDigest()).toEqual({ sent: 0, empty: true });
    expect(await db.notification.count({ where: { event: "ai.digest" } })).toBe(0);
  });

  it("finds unanswered questions, recurring incidents and often-cited pages past review", async () => {
    // Questions Ask couldn't answer, and one marked not helpful.
    for (const q of ["How do I reset the scale indicator?", "Reset the scale indicator how?"])
      await db.askQuestion.create({ data: { userId: agentUser.id, question: q, lowConfidence: true } });
    await db.askQuestion.create({
      data: { userId: agentUser.id, question: "Where is the VPN profile?", feedback: "NOT_HELPFUL" },
    });

    // Three similar incidents, and one unrelated.
    for (let i = 0; i < 3; i++)
      await incident("Outlook keeps asking for my password", "Outlook keeps prompting for the password on my PC.");
    await incident("Forklift scanner battery", "The forklift scanner battery dies by noon.");

    // A page cited twice, past its review date.
    const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "infrastructure" } });
    const book = await createBook(testActor(["AGENT"]), { name: "Email", shelfIds: [shelf.id] });
    const page = await createPage(testActor(["AGENT"]), { bookId: book.id, title: "Outlook password prompts" });
    await db.page.update({ where: { id: page.id }, data: { reviewDueAt: new Date(Date.now() - 86_400_000) } });
    for (let i = 0; i < 2; i++)
      await db.askQuestion.create({
        data: {
          userId: agentUser.id,
          question: `Outlook password ${i}`,
          citations: [{ n: 1, kind: "page", pageId: page.id, anchor: "a", quote: "x" }],
        },
      });

    const d = await buildDigest();
    expect(d.questions).toMatchObject({ notCovered: 2, notHelpful: 1 });
    expect(d.questions.groups[0]).toMatchObject({ count: 2 });
    expect(d.recurring).toHaveLength(1);
    expect(d.recurring[0]).toMatchObject({ count: 3, title: "Outlook keeps asking for my password" });
    expect(d.stalePages).toEqual([expect.objectContaining({ pageId: page.id, cites: 2 })]);

    // Knowledge Managers (and Admins) hear about it, in the app and by email; agents don't.
    await mutate(systemActor(), async (tx) => {
      await writeSetting(tx, systemActor(), "email.mailbox", "helpdesk@ithub.test");
      await writeSetting(tx, systemActor(), "email.enabled", true);
    });
    clearSettingsCache();
    const r = await sendDigest();
    expect(r.empty).toBe(false);
    const notes = await db.notification.findMany({ where: { event: "ai.digest" } });
    expect(notes.map((n) => n.userId)).toContain(km.id);
    expect(notes.map((n) => n.userId)).not.toContain(agentUser.id);
    expect(notes[0]!.link).toBe("/reports/digest");
    expect(
      await db.emailMessage.count({ where: { direction: "OUTBOUND", subject: { startsWith: "Docs digest" } } }),
    ).toBeGreaterThan(0);
  });

  it("leaves out recurring incidents a problem already covers (PLAN §13.1 G)", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++)
      ids.push(
        (await incident("Outlook keeps asking for my password", "Outlook keeps prompting for the password on my PC."))
          .id,
      );
    expect((await buildDigest()).recurring).toHaveLength(1);
    await createProblem(personActor(agentUser.id, ["AGENT"]), { incidentIds: [ids[0]!] });
    // One of the three is on a problem: the other two aren't enough to count as recurring.
    expect((await buildDigest()).recurring).toEqual([]);
  });

  it("isn't sent when the digest is turned off", async () => {
    await db.askQuestion.create({ data: { userId: agentUser.id, question: "Unanswered?", lowConfidence: true } });
    await mutate(systemActor(), (tx) =>
      writeSetting(tx, systemActor(), "ai.features", {
        ask: true,
        triage: true,
        duplicates: true,
        summaries: true,
        ticketPanel: true,
        kbDrafts: true,
        digest: false,
        teamsIntake: true,
      }),
    );
    clearSettingsCache();
    expect(await sendDigest()).toEqual({ sent: 0, empty: true });
  });
});
