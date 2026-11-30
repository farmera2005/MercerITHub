import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PermissionsScreen } from "@/features/docs/components/permissions-screen";
import { getChapter } from "@/features/docs/service/tree";
import { bookUrl, chapterUrl } from "@/features/docs/urls";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Chapter permissions" };

export default async function ChapterPermissionsPage({
  params,
}: PageProps<"/books/[book]/chapter/[chapter]/permissions">) {
  const actor = await requireActor();
  const { book: bookSlug, chapter: slug } = await params;
  const data = await getChapter(actor, bookSlug, slug);
  if (!data) notFound();
  return (
    <PermissionsScreen
      actor={actor}
      entity={{ type: "CHAPTER", id: data.chapter.id }}
      title={data.chapter.name}
      crumbs={[
        { label: data.book.name, href: bookUrl(data.book.slug) },
        { label: data.chapter.name, href: chapterUrl(data.book.slug, data.chapter.slug) },
      ]}
    />
  );
}
