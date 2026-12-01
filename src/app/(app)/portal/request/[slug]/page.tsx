import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CatalogIcon } from "@/features/tickets/components/catalog-icon";
import { RequestForm } from "@/features/tickets/components/request-form";
import { fieldDefs, getCatalogItem } from "@/features/tickets/service/catalog";
import { listSites } from "@/features/admin/sites";
import { NotFoundError } from "@/server/errors";
import { requireActor } from "@/server/session";

async function load(slug: string) {
  try {
    const item = await getCatalogItem(decodeURIComponent(slug));
    if (!item.isActive) notFound();
    return item;
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
}

export async function generateMetadata({ params }: PageProps<"/portal/request/[slug]">): Promise<Metadata> {
  return { title: (await load((await params).slug)).name };
}

/** A catalog request: the item's form (PLAN.md §10.2). */
export default async function RequestPage({ params }: PageProps<"/portal/request/[slug]">) {
  await requireActor();
  const item = await load((await params).slug);
  const sites = await listSites();
  const approval = item.approvalSteps.length > 0;
  return (
    <main className="mx-auto grid max-w-3xl gap-6 p-6">
      <div className="grid gap-2">
        <div className="text-muted-foreground text-sm">
          <Link href="/portal" className="hover:underline">
            Get help
          </Link>{" "}
          › Request something
        </div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold">
          <CatalogIcon name={item.icon} className="text-primary size-6" />
          {item.name}
        </h1>
        {item.description && <p className="text-muted-foreground text-sm">{item.description}</p>}
        <p className="text-muted-foreground text-sm" data-testid="approval-note">
          {approval
            ? "Once you send it, it goes to the manager for approval. IT starts work when it's approved."
            : "IT starts on it as soon as you send it."}
        </p>
      </div>
      <RequestForm
        item={{ slug: item.slug, name: item.name }}
        fields={fieldDefs(item)}
        sites={sites.filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name }))}
      />
    </main>
  );
}
