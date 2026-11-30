import type { Metadata } from "next";
import Link from "next/link";
import { BookOpen } from "lucide-react";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { listBooks } from "@/features/docs/service/tree";
import { bookUrl } from "@/features/docs/urls";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Books" };

export default async function BooksPage() {
  const actor = await requireActor();
  const books = await listBooks(actor);
  return (
    <main className="mx-auto grid max-w-screen-xl gap-6 p-6">
      <Breadcrumbs items={[{ label: "Shelves", href: "/shelves" }, { label: "All books" }]} />
      <h1 className="text-2xl font-semibold">All books</h1>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {books.map((b) => (
          <li key={b.id}>
            <Link href={bookUrl(b.slug)} className="hover:bg-accent/40 grid h-full gap-1 rounded-lg border p-4">
              <span className="flex items-center gap-2 font-medium">
                <BookOpen className="text-primary size-4" aria-hidden />
                {b.name}
              </span>
              {b.description && <span className="text-muted-foreground line-clamp-2 text-sm">{b.description}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
