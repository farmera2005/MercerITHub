import type { Metadata } from "next";
import Link from "next/link";
import { Library, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { listShelves } from "@/features/docs/service/tree";
import { shelfUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Shelves" };

export default async function ShelvesPage() {
  const actor = await requireActor();
  const shelves = await listShelves(actor);
  return (
    <main className="mx-auto grid max-w-screen-xl gap-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Shelves</h1>
        <div className="flex gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href="/books">All books</Link>
          </Button>
          {can(actor, "docs.manageShelves") && (
            <Button asChild size="sm">
              <Link href="/shelves/new">
                <Plus /> New shelf
              </Link>
            </Button>
          )}
        </div>
      </div>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="shelf-list">
        {shelves.map((s) => (
          <li key={s.id}>
            <Link
              href={shelfUrl(s.slug)}
              className="hover:border-primary/50 hover:bg-accent/40 grid h-full gap-2 rounded-xl border p-4 transition-colors"
            >
              <div className="flex items-center gap-2 font-medium">
                <Library className="text-primary size-4" aria-hidden />
                {s.name}
              </div>
              {s.description && <p className="text-muted-foreground line-clamp-2 text-sm">{s.description}</p>}
              <p className="text-muted-foreground mt-auto text-xs">
                {s.bookCount} book{s.bookCount === 1 ? "" : "s"}
              </p>
            </Link>
          </li>
        ))}
      </ul>
      {shelves.length === 0 && <p className="text-muted-foreground">There are no shelves you can see yet.</p>}
    </main>
  );
}
