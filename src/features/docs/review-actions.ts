"use server";

import { revalidatePath } from "next/cache";
import { serverAction } from "@/server/actions";
import { db } from "@/server/db";
import {
  approveRevision,
  RejectInput,
  rejectRevision,
  restoreRevision,
  RestoreRevisionInput,
  ReviewInput,
} from "./service/revisions";
import { pageUrl } from "./urls";

async function urlOf(pageId: string) {
  const p = await db.page.findUniqueOrThrow({
    where: { id: pageId },
    select: { slug: true, book: { select: { slug: true } } },
  });
  return pageUrl(p.book.slug, p.slug);
}

export const approveAction = serverAction(
  ReviewInput,
  async (actor, input) => {
    await approveRevision(actor, input);
    const r = await db.pageRevision.findUniqueOrThrow({ where: { id: input.revisionId }, select: { pageId: true } });
    revalidatePath("/", "layout");
    return { url: await urlOf(r.pageId) };
  },
  { permission: "docs.review" },
);

export const rejectAction = serverAction(
  RejectInput,
  async (actor, input) => {
    await rejectRevision(actor, input);
    revalidatePath("/", "layout");
    return { url: "/reviews" };
  },
  { permission: "docs.review" },
);

export const restoreRevisionAction = serverAction(RestoreRevisionInput, async (actor, input) => {
  const result = await restoreRevision(actor, input);
  revalidatePath("/", "layout");
  return { ...result, url: await urlOf(input.pageId) };
});
