import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { PageDetailsForm } from "@/features/docs/components/page-details-form";
import { getPageDetails } from "@/features/docs/service/metadata";
import { getPageBySlug } from "@/features/docs/service/tree";
import { bookUrl, pageUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Page details" };

export default async function PageDetailsPage({ params }: PageProps<"/books/[book]/page/[page]/details">) {
  const actor = await requireActor();
  const { book: bookSlug, page: slug } = await params;
  const data = await getPageBySlug(actor, bookSlug, slug);
  if (!data || !(await can(actor, "update", { type: "PAGE", id: data.page.id }))) notFound();
  const { book, page } = data;
  const details = await getPageDetails(actor, page.id);
  const url = pageUrl(book.slug, page.slug);
  return (
    <main className="grid max-w-3xl gap-4 py-6">
      <Breadcrumbs
        items={[{ label: book.name, href: bookUrl(book.slug) }, { label: page.title, href: url }, { label: "Details" }]}
      />
      <h1 className="text-xl font-semibold">Page details</h1>
      <PageDetailsForm
        pageId={page.id}
        returnTo={url}
        initial={details}
        sensitive={{ canMark: can(actor, "docs.markSensitive"), canClear: can(actor, "docs.unmarkSensitive") }}
      />
    </main>
  );
}
