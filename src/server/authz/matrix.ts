import type { Role } from "@/generated/prisma/enums";

/**
 * System (non-docs) permissions by role: the single place that says which role may do what.
 * Docs content permissions (view/create/update/delete on shelves, books, chapters and pages)
 * are NOT here; they come from role defaults + overrides via resolved_permissions.
 */
export const SYSTEM_ACTIONS = [
  // administration
  "admin.access", // see the Admin area at all
  "admin.settings",
  "admin.users", // view users and their roles
  "admin.resetAuthenticator", // reset a person's IT Hub authenticator (LDAP sign-in, decision 34)
  "admin.groups", // register Entra groups, view members
  "admin.audit", // read the audit log
  "admin.jobs", // job queues, retry failed jobs, run scheduled jobs now
  "admin.roleDefaults", // edit global docs permissions per role
  "admin.imports", // BookStack / zip imports
  "admin.recycleBin",
  "admin.apiTokens", // create and revoke scoped API tokens
  // knowledge management
  "docs.review", // approve or reject page edits
  "docs.manageTemplates",
  "docs.manageTags",
  "docs.manageShelves", // create shelves, put books on shelves
  "docs.managePermissions", // edit overrides on shelves/books/chapters/pages
  "docs.markSensitive",
  "docs.unmarkSensitive",
  "docs.publishDirectly", // edits go live without review (decision 5a)
  "docs.staleReport",
  // service desk (decision 33)
  "tickets.work", // see every ticket; reply, internal notes, edit, assign, resolve, quick-create
  "tickets.reviewEmail", // the review queue: emails from unknown senders
  "tickets.delete", // soft-delete; restore from the recycle bin
  "tickets.manageSharedFilters", // queues everyone sees
  "servicedesk.configure", // services, categories, groups, priority matrix, SLAs, calendars, canned responses, email
  "catalog.manage", // catalog items, forms, approvals, checklists
  "approvals.override", // decide an approval that's assigned to someone else
] as const;

export type SystemAction = (typeof SYSTEM_ACTIONS)[number];

const KM: SystemAction[] = [
  "docs.review",
  "docs.manageTemplates",
  "docs.manageTags",
  "docs.manageShelves",
  "docs.managePermissions",
  "docs.markSensitive",
  "docs.unmarkSensitive",
  "docs.publishDirectly",
  "docs.staleReport",
];

const AGENT: SystemAction[] = ["docs.markSensitive", "docs.staleReport", "tickets.work", "tickets.reviewEmail"];

export const ROLE_MATRIX: Record<Role, readonly SystemAction[]> = {
  REQUESTER: [],
  APPROVER: [],
  AGENT,
  KNOWLEDGE_MANAGER: KM,
  ADMIN: [...SYSTEM_ACTIONS],
};

export function roleAllows(roles: readonly Role[], action: SystemAction): boolean {
  return roles.some((r) => ROLE_MATRIX[r].includes(action));
}

/** Roles that hold a system action (e.g. who can own docs). Keeps role lists out of queries. */
export function rolesWith(action: SystemAction): Role[] {
  return (Object.keys(ROLE_MATRIX) as Role[]).filter((r) => ROLE_MATRIX[r].includes(action));
}
