import Link from "next/link";
import { redirect } from "next/navigation";
import { roleLabels } from "@/components/shell/app-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { setupNeeded } from "@/features/admin/setup";
import { FavoritesList } from "@/features/docs/components/favorites-list";
import { listFavorites, recentlyViewed } from "@/features/docs/service/personal";
import { myPendingRevisions } from "@/features/docs/service/revisions";
import { recentlyUpdated } from "@/features/docs/service/tree";
import { pageUrl } from "@/features/docs/urls";
import { formatDate, formatDateTime } from "@/lib/format";
import { requireActor } from "@/server/session";

export default async function Home() {
  const actor = await requireActor();
  // First run: send admins to the setup wizard until someone finishes it.
  if (await setupNeeded(actor)) redirect("/setup");
  const [updated, viewed, favorites, mine] = await Promise.all([
    recentlyUpdated(actor, 10),
    recentlyViewed(actor, 10),
    listFavorites(actor),
    myPendingRevisions(actor),
  ]);
  return (
    <main className="mx-auto grid max-w-screen-xl gap-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold" data-testid="welcome">
          Welcome, {actor.displayName}
        </h1>
        <p className="text-muted-foreground mt-1">
          Signed in as {roleLabels(actor).join(", ")}.{" "}
          <Link href="/shelves" className="underline">
            Browse the docs
          </Link>
          .
        </p>
      </div>
      {mine.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>My drafts and reviews</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-sm" data-testid="my-drafts">
              {mine.map((r) => (
                <li key={r.id} className="flex flex-wrap items-baseline gap-2">
                  <Link
                    href={pageUrl(r.page.book.slug, r.page.slug) + (r.state === "DRAFT" ? "/edit" : "")}
                    className="hover:underline"
                  >
                    {r.title}
                  </Link>
                  <span className="text-muted-foreground text-xs">
                    v{r.version} ·{" "}
                    {r.state === "IN_REVIEW" ? "waiting for review" : r.state === "DRAFT" ? "draft" : "rejected"}
                    {r.reviewComment ? `: ${r.reviewComment}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Recently updated</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-sm" data-testid="recently-updated">
              {updated.map((p) => (
                // min-w-0: a grid item is otherwise as wide as its untruncated title, pushing the date out.
                <li key={p.id} className="flex min-w-0 items-baseline justify-between gap-2">
                  <Link href={pageUrl(p.book.slug, p.slug)} className="truncate hover:underline" title={p.title}>
                    {p.title}
                  </Link>
                  <span className="text-muted-foreground shrink-0 text-xs" title={formatDateTime(p.publishedAt)}>
                    {formatDate(p.publishedAt)}
                  </span>
                </li>
              ))}
              {updated.length === 0 && <li className="text-muted-foreground">Nothing yet.</li>}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Recently viewed</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-sm" data-testid="recently-viewed">
              {viewed.map((v) => (
                <li key={v.pageId}>
                  <Link href={pageUrl(v.page.book.slug, v.page.slug)} className="hover:underline">
                    {v.page.title}
                  </Link>
                  <span className="text-muted-foreground"> · {v.page.book.name}</span>
                </li>
              ))}
              {viewed.length === 0 && <li className="text-muted-foreground">Pages you open show up here.</li>}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Favorites</CardTitle>
          </CardHeader>
          <CardContent>
            <FavoritesList favorites={favorites} />
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
