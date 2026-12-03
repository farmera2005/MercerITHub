import type { Actor } from "@/server/actor";
import { can } from "@/server/authz";
import type { NavEntry, NavSection } from "./nav-types";

/** What the menu shows numbers for; fetched by the (app) layout. */
export interface MainNavData {
  reviewCount: number;
  approvalCount: number;
  /** IT staff only (tickets.work): the queues' open counts. */
  queues?: {
    mine: number;
    unassigned: number;
    breaching: number;
    groups: Array<{ id: string; name: string; open: number }>;
  };
  /** IT staff only: their own and the shared saved filters. */
  savedFilters?: Array<{ name: string; ownerId: string | null; filter: unknown }>;
  /** Mail waiting in email review, for those who may review it. */
  emailReviewCount?: number | null;
  /** The AI reports (Doc gaps, the digest, the evaluation), while AI is on. */
  showDocGaps: boolean;
}

const queueLink = (params: Record<string, string>) => `/tickets?${new URLSearchParams(params).toString()}`;

/**
 * The main menu for this person (owner, 2026-12-03): on the left, with ticketing under Tickets and
 * the documentation under Documentation. Permission checks via can(), as the top bar did.
 */
export function mainNav(actor: Actor, d: MainNavData): NavSection[] {
  const tickets: NavEntry[] = [];
  if (can(actor, "tickets.work") && d.queues) {
    const q = d.queues;
    tickets.push(
      { href: "/tickets/new", label: "New ticket", icon: "new", testId: "new-ticket" },
      {
        href: queueLink({ queue: "mine" }),
        label: "My tickets",
        count: q.mine,
        testId: "queue-mine",
        isDefault: true,
      },
      {
        href: queueLink({ queue: "unassigned" }),
        label: "Unassigned",
        count: q.unassigned,
        testId: "queue-unassigned",
      },
      {
        href: queueLink({ queue: "breaching" }),
        label: "Breaching soon",
        count: q.breaching,
        testId: "queue-breaching",
      },
      { href: queueLink({ queue: "all" }), label: "All open" },
    );
    if (d.emailReviewCount != null)
      tickets.push({
        href: "/tickets/email-review",
        label: "Email review",
        count: d.emailReviewCount,
        testId: "queue-email-review",
      });
    if (q.groups.length) {
      tickets.push({ heading: "Groups" });
      for (const g of q.groups)
        tickets.push({ href: queueLink({ queue: "group", groupId: g.id }), label: g.name, count: g.open });
    }
    if (d.savedFilters?.length) {
      tickets.push({ heading: "Saved" });
      for (const s of d.savedFilters)
        tickets.push({
          href: queueLink(
            Object.fromEntries(Object.entries((s.filter ?? {}) as Record<string, string>).filter(([, v]) => v)),
          ),
          label: `${s.name}${s.ownerId ? "" : " (shared)"}`,
        });
    }
    tickets.push({ heading: "Requests" });
  }
  tickets.push({ href: "/portal", label: "Get help", icon: "help" });
  if (d.approvalCount > 0)
    tickets.push({
      href: "/approvals",
      label: "Approvals",
      icon: "approvals",
      count: d.approvalCount,
      countBadge: true,
      countTestId: "approval-count",
    });

  const docs: NavEntry[] = [
    { href: "/shelves", label: "Shelves" },
    { href: "/books", label: "Books" },
    { href: "/favorites", label: "Favorites" },
    { href: "/tags", label: "Tags" },
  ];
  if (can(actor, "docs.review"))
    docs.push({
      href: "/reviews",
      label: "Reviews",
      // Only when there are some, as in the top bar before.
      ...(d.reviewCount > 0 ? { count: d.reviewCount, countBadge: true, countTestId: "review-count" } : {}),
    });
  if (can(actor, "docs.manageTemplates")) docs.push({ href: "/templates", label: "Templates" });
  const reports: NavEntry[] = [
    ...(can(actor, "docs.staleReport") ? [{ href: "/reports/stale-docs", label: "Stale docs" }] : []),
    ...(can(actor, "docs.review") ? [{ href: "/reports/feedback", label: "Feedback" }] : []),
    ...(d.showDocGaps
      ? [
          { href: "/reports/doc-gaps", label: "Doc gaps" },
          { href: "/reports/digest", label: "Weekly digest" },
        ]
      : []),
    ...(d.showDocGaps && can(actor, "ai.evaluation") ? [{ href: "/reports/evaluation", label: "AI evaluation" }] : []),
  ];
  if (reports.length) docs.push({ heading: "Reports" }, ...reports);

  return [
    { kind: "link", link: { href: "/", label: "Home", icon: "home", exact: true } },
    { kind: "group", id: "tickets", label: "Tickets", icon: "tickets", items: tickets },
    { kind: "group", id: "docs", label: "Documentation", icon: "docs", items: docs },
    ...(can(actor, "admin.access")
      ? [{ kind: "link" as const, link: { href: "/admin", label: "Admin", icon: "admin" as const } }]
      : []),
  ];
}
