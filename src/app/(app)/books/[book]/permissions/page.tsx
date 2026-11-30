import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PermissionsScreen } from "@/features/docs/components/permissions-screen";
import { getBook } from "@/features/docs/service/tree";
import { bookUrl } from "@/features/docs/urls";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Book permissions" };

export default async function BookPermissionsPage({ params }: PageProps<"/books/[book]/permissions">) {
  const actor = await requireActor();
  const data = await getBook(actor, (await params).book);
  if (!data) notFound();
  return (
    <PermissionsScreen
      actor={actor}
      entity={{ type: "BOOK", id: data.book.id }}
      title={data.book.name}
      crumbs={[{ label: data.book.name, href: bookUrl(data.book.slug) }]}
    />
  );
}
