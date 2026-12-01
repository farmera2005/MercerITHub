import "server-only";
import { absoluteUrl } from "@/features/tickets/email/outgoing";
import { notify } from "@/features/tickets/service/notify";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { mutate } from "@/server/mutate";
import { getSetting } from "@/server/settings";
import { pageUrl } from "../urls";

/**
 * Page-owner review reminders (decision 7): each owner hears about their pages that are overdue
 * or due within "due soon" days (Admin → Settings), at most once a week, in the app and by email
 * (their notification settings, event "page.review_due"). Run daily by the worker.
 */
const STATE_KEY = "docs.reviewReminders";
export const REMIND_EVERY_DAYS = 7;
const DAY_MS = 24 * 3600_000;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const day = (d: Date) => d.toISOString().slice(0, 10);

export async function sendReviewReminders(now = new Date()): Promise<{ owners: number; pages: number }> {
  const soon = await getSetting("docs.staleDueSoonDays");
  const horizon = new Date(now.getTime() + soon * DAY_MS);
  const pages = await db.page.findMany({
    where: {
      deletedAt: null,
      book: { deletedAt: null },
      ownerId: { not: null },
      owner: { isActive: true },
      reviewDueAt: { lte: horizon },
    },
    orderBy: { reviewDueAt: "asc" },
    select: { id: true, title: true, slug: true, reviewDueAt: true, ownerId: true, book: { select: { slug: true } } },
  });
  const byOwner = new Map<string, typeof pages>();
  for (const p of pages) byOwner.set(p.ownerId!, [...(byOwner.get(p.ownerId!) ?? []), p]);

  const row = await db.systemState.findUnique({ where: { key: STATE_KEY } });
  const last = (row?.value ?? {}) as Record<string, string>;
  const sent: Record<string, string> = { ...last };
  let owners = 0;
  let count = 0;
  for (const [ownerId, list] of byOwner) {
    const prev = Date.parse(last[ownerId] ?? "");
    if (Number.isFinite(prev) && now.getTime() - prev < REMIND_EVERY_DAYS * DAY_MS) continue;
    const overdue = list.filter((p) => p.reviewDueAt! < now).length;
    const links = await Promise.all(
      list.map(async (p) => ({
        ...p,
        href: (await absoluteUrl(pageUrl(p.book.slug, p.slug))) ?? pageUrl(p.book.slug, p.slug),
      })),
    );
    const title =
      list.length === 1
        ? `"${list[0]!.title}" is ${overdue ? "overdue" : "due"} for review`
        : `${list.length} pages you own are ${overdue ? `due for review (${overdue} overdue)` : "due for review soon"}`;
    await mutate(systemActor(), async (tx) => {
      await notify(tx, {
        userIds: [ownerId],
        event: "page.review_due",
        title,
        body: list
          .map((p) => `${p.title} (due ${day(p.reviewDueAt!)})`)
          .join("\n")
          .slice(0, 900),
        link: pageUrl(list[0]!.book.slug, list[0]!.slug),
        email: {
          intro:
            "These pages you own need a review: check they're still right, then save them (that sets the next review date).",
          html: `<ul>${links
            .map(
              (p) =>
                `<li><a href="${esc(p.href)}">${esc(p.title)}</a>: due ${day(p.reviewDueAt!)}${p.reviewDueAt! < now ? " (overdue)" : ""}</li>`,
            )
            .join("")}</ul>`,
        },
      });
      await audit(tx, {
        action: "docs.review_reminder",
        entityType: "user",
        entityId: ownerId,
        summary: `Review reminder: ${list.length} page${list.length === 1 ? "" : "s"}`,
        after: { pageIds: list.map((p) => p.id) },
      });
    });
    sent[ownerId] = now.toISOString();
    owners++;
    count += list.length;
  }
  if (owners) {
    await db.systemState.upsert({
      where: { key: STATE_KEY },
      create: { key: STATE_KEY, value: sent },
      update: { value: sent },
    });
  }
  return { owners, pages: count };
}
