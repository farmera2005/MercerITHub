import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PermissionsScreen } from "@/features/docs/components/permissions-screen";
import { getPageBySlug } from "@/features/docs/service/tree";
import { bookUrl, pageUrl } from "@/features/docs/urls";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Page permissions" };

export default async function PagePermissionsPage({ params }: PageProps<"/books/[book]/page/[page]/permissions">) {
  const actor = await requireActor();
  const { book: bookSlug, page: slug } = await params;
  const data = await getPageBySlug(actor, bookSlug, slug);
  if (!data) notFound();
  return (
    <PermissionsScreen
      actor={actor}
      entity={{ type: "PAGE", id: data.page.id }}
      title={data.page.title}
      crumbs={[
        { label: data.book.name, href: bookUrl(data.book.slug) },
        { label: data.page.title, href: pageUrl(data.book.slug, data.page.slug) },
      ]}
    />
  );
}
