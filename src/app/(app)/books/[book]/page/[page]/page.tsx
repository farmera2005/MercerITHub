import type { Metadata } from "next";
import Link from "next/link";
import { after } from "next/server";
import { notFound, redirect } from "next/navigation";
import { FolderInput, History, Lock, Pencil, Shield, SlidersHorizontal } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { AttachmentsSection } from "@/features/docs/components/attachments-section";
import { DeleteButton } from "@/features/docs/components/delete-button";
import { DocContent } from "@/features/docs/components/doc-content";
import { resolveIncludes } from "@/features/docs/content/includes";
import { FavoriteButton } from "@/features/docs/components/favorite-button";
import { ExportMenu } from "@/features/docs/export/export-menu";
import { FeedbackWidget } from "@/features/docs/components/feedback-widget";
import { SensitiveBadge, StatusBadge } from "@/features/docs/components/status-badge";
import { TagList } from "@/features/docs/components/tag-list";
import { PageToc, tocFromHtml } from "@/features/docs/components/page-toc";
import { listPageAttachments } from "@/features/docs/service/attachments";
import { getTags, myFeedback, recordSensitiveView } from "@/features/docs/service/metadata";
import { isFavorite, recordPageView } from "@/features/docs/service/personal";
import { getPageBySlug, resolveOldSlug } from "@/features/docs/service/tree";
import { bookUrl, chapterUrl, pageUrl } from "@/features/docs/urls";
import { businessToday, formatDateTime, formatDay, isoDay } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export async function generateMetadata({ params }: PageProps<"/books/[book]/page/[page]">): Promise<Metadata> {
  return { title: decodeURIComponent((await params).page).replace(/-/g, " ") };
}

export default async function PageView({ params }: PageProps<"/books/[book]/page/[page]">) {
  const actor = await requireActor();
  const { book: bookSlug, page: slug } = await params;
  const data = await getPageBySlug(actor, bookSlug, slug);
  if (!data) {
    const moved = await resolveOldSlug(actor, "PAGE", slug, bookSlug);
    if (moved?.bookSlug) redirect(pageUrl(moved.bookSlug, moved.slug));
    notFound();
  }
  const { book, page } = data;
  const ref = { type: "PAGE" as const, id: page.id };
  const [canUpdate, canDelete, fav, tags, feedback] = await Promise.all([
    can(actor, "update", ref),
    can(actor, "delete", ref),
    isFavorite(actor, "PAGE", page.id),
    getTags("PAGE", page.id),
    myFeedback(actor, page.id),
  ]);
  const attachments = await listPageAttachments(actor, page.id, { includeBlocked: canUpdate });
  // Section 5.2: every view of a Sensitive page is audited (before the content is sent).
  if (page.isSensitive) await recordSensitiveView(actor, page.id, page.title);
  after(() => recordPageView(actor, page.id));
  const overdue = !!page.reviewDueAt && isoDay(page.reviewDueAt) < businessToday();
  const html = page.publishedRevision ? await resolveIncludes(actor, page.publishedRevision.html) : "";
  const toc = tocFromHtml(html);
  const base = pageUrl(book.slug, page.slug);

  return (
    <div className="flex gap-8 py-6">
      <main className="min-w-0 flex-1">
        <Breadcrumbs
          items={[
            { label: book.name, href: bookUrl(book.slug) },
            ...(page.chapter ? [{ label: page.chapter.name, href: chapterUrl(book.slug, page.chapter.slug) }] : []),
            { label: page.title },
          ]}
        />
        <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-3xl font-semibold" data-testid="page-title">
              {page.title}
            </h1>
            <p className="text-muted-foreground mt-1 flex flex-wrap items-center gap-2 text-sm">
              {page.status === "PUBLISHED" ? (
                <span>
                  Updated {formatDateTime(page.publishedAt)}
                  {page.publishedRevision ? ` by ${page.publishedRevision.author.name}` : ""}
                </span>
              ) : (
                <StatusBadge status={page.status} />
              )}
              {page.isSensitive && <SensitiveBadge />}
              {page.owner && <span>· Owner: {page.owner.name}</span>}
              {canUpdate && page.reviewDueAt && (
                <span className={overdue ? "text-destructive" : undefined} data-testid="review-due">
                  · Review {overdue ? "overdue since" : "due"} {formatDay(page.reviewDueAt)}
                </span>
              )}
              {page.status === "PUBLISHED" && page.pendingRevisionId && (
                <Badge variant="outline" data-testid="edit-in-review">
                  {can(actor, "docs.review") ? (
                    <Link href={`/reviews/${page.pendingRevisionId}`}>Edit in review</Link>
                  ) : (
                    "Edit in review"
                  )}
                </Badge>
              )}
            </p>
          </div>
          <div className="no-print flex flex-wrap items-center gap-1">
            <FavoriteButton type="PAGE" id={page.id} initial={fav} />
            {page.status === "PUBLISHED" && <ExportMenu type="PAGE" id={page.id} print />}
            {canUpdate && (
              <Button asChild size="sm">
                <Link href={`${base}/edit`}>
                  <Pencil /> Edit
                </Link>
              </Button>
            )}
            <Button asChild variant="ghost" size="sm">
              <Link href={`${base}/history`}>
                <History /> History
              </Link>
            </Button>
            {canUpdate && (
              <Button asChild variant="ghost" size="sm">
                <Link href={`${base}/details`}>
                  <SlidersHorizontal /> Details
                </Link>
              </Button>
            )}
            {canUpdate && (
              <Button asChild variant="ghost" size="sm">
                <Link href={`${base}/move`}>
                  <FolderInput /> Move
                </Link>
              </Button>
            )}
            {can(actor, "docs.managePermissions") && (
              <Button asChild variant="ghost" size="sm">
                <Link href={`${base}/permissions`}>
                  <Shield /> Permissions
                </Link>
              </Button>
            )}
            {canDelete && <DeleteButton type="PAGE" id={page.id} name={page.title} returnTo={bookUrl(book.slug)} />}
          </div>
        </div>
        <div className="mt-3">
          <TagList tags={tags} />
        </div>
        {page.isSensitive && (
          <Alert variant="warning" className="mt-4" data-testid="sensitive-banner">
            <Lock />
            <AlertTitle>Sensitive page</AlertTitle>
            <AlertDescription>
              Your view of this page is logged. Its content is never sent to AI features. Don&apos;t copy it into
              tickets or email.
            </AlertDescription>
          </Alert>
        )}
        {html ? (
          <div className="mt-6 pl-6">
            <DocContent html={html} />
          </div>
        ) : (
          <p className="text-muted-foreground mt-6">This page has no published content yet.</p>
        )}
        <AttachmentsSection pageId={page.id} items={attachments} canEdit={canUpdate} />
        {page.status === "PUBLISHED" && (
          <FeedbackWidget
            pageId={page.id}
            initial={feedback ? { helpful: feedback.helpful, comment: feedback.comment } : null}
          />
        )}
      </main>
      {toc.length > 1 && (
        <aside className="no-print sticky top-20 hidden max-h-[calc(100dvh-6rem)] w-56 shrink-0 self-start overflow-y-auto 2xl:block">
          <PageToc items={toc} />
        </aside>
      )}
    </div>
  );
}
