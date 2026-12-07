import Link from "next/link";
import { notFound } from "next/navigation";
import { can, type SystemAction } from "@/server/authz";
import { requireActor } from "@/server/session";

const NAV: Array<{ href: string; label: string; permission: SystemAction }> = [
  { href: "/setup", label: "Setup wizard", permission: "admin.settings" },
  { href: "/admin/address", label: "Address and HTTPS", permission: "admin.settings" },
  { href: "/admin/remote-access", label: "Remote access", permission: "admin.settings" },
  { href: "/admin/active-directory", label: "Active Directory", permission: "admin.settings" },
  { href: "/admin/microsoft", label: "Microsoft sign-in", permission: "admin.settings" },
  { href: "/admin/email", label: "Email", permission: "admin.settings" },
  { href: "/admin/ninjaone", label: "NinjaOne", permission: "admin.settings" },
  { href: "/admin/teams", label: "Teams", permission: "teams.configure" },
  { href: "/admin/ai", label: "AI", permission: "ai.configure" },
  { href: "/admin/ai/usage", label: "AI usage", permission: "ai.configure" },
  // With the docs reports, so Knowledge Managers (no Admin area) can reach it too.
  { href: "/reports/evaluation", label: "AI evaluation", permission: "ai.evaluation" },
  { href: "/admin/sites", label: "Sites", permission: "admin.settings" },
  { href: "/admin/settings", label: "Settings", permission: "admin.settings" },
  { href: "/admin/services", label: "Services and categories", permission: "servicedesk.configure" },
  { href: "/admin/assignment-groups", label: "Assignment groups", permission: "servicedesk.configure" },
  { href: "/admin/priority", label: "Priority matrix", permission: "servicedesk.configure" },
  { href: "/admin/sla", label: "SLA policies", permission: "servicedesk.configure" },
  { href: "/admin/calendars", label: "Calendars", permission: "servicedesk.configure" },
  { href: "/admin/canned-responses", label: "Canned responses", permission: "servicedesk.configure" },
  { href: "/admin/catalog", label: "Catalog", permission: "catalog.manage" },
  { href: "/admin/changes", label: "Changes", permission: "changes.configure" },
  { href: "/admin/users", label: "Users", permission: "admin.users" },
  { href: "/admin/groups", label: "Groups", permission: "admin.groups" },
  { href: "/admin/role-defaults", label: "Role defaults", permission: "admin.roleDefaults" },
  { href: "/admin/audit", label: "Audit log", permission: "admin.audit" },
  { href: "/admin/imports", label: "Imports", permission: "admin.imports" },
  { href: "/admin/api-tokens", label: "API tokens", permission: "admin.apiTokens" },
  { href: "/admin/jobs", label: "Jobs", permission: "admin.jobs" },
  { href: "/admin/recycle-bin", label: "Recycle bin", permission: "admin.recycleBin" },
];

/** Admin area: hidden (404) from anyone without admin access. */
export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const actor = await requireActor();
  if (!can(actor, "admin.access")) notFound();
  return (
    <div className="mx-auto flex max-w-screen-2xl gap-6 p-6">
      <nav className="w-48 shrink-0" aria-label="Admin">
        <h2 className="text-muted-foreground mb-2 text-xs font-semibold tracking-wide uppercase">Admin</h2>
        <ul className="grid gap-0.5 text-sm">
          {NAV.filter((n) => can(actor, n.permission)).map((n) => (
            <li key={n.href}>
              <Link href={n.href} className="hover:bg-accent block rounded-md px-3 py-1.5">
                {n.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
