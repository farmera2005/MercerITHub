import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listUsers, UserListQuery } from "@/features/admin/users";
import { formatDateTime, ROLE_NAMES } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Users" };

export default async function UsersPage({ searchParams }: PageProps<"/admin/users">) {
  const actor = await requireActor();
  if (!can(actor, "admin.users")) notFound();
  const query = UserListQuery.parse(await searchParams);
  const { total, users, pageSize } = await listUsers(query);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const qs = (page: number) =>
    new URLSearchParams({ ...(query.q ? { q: query.q } : {}), status: query.status, page: String(page) });

  return (
    <section className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">Users</h1>
        <p className="text-muted-foreground text-sm">
          From the directory (nightly sync and sign-in). Roles come from the AD groups mapped under Admin → Active
          Directory, or, without AD, from Entra app roles.
        </p>
      </div>
      <form className="flex flex-wrap gap-2" role="search">
        <Input name="q" defaultValue={query.q} placeholder="Name, email or department" className="max-w-xs" />
        <select
          name="status"
          defaultValue={query.status}
          className="border-input h-9 rounded-md border bg-transparent px-2 text-sm"
        >
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
          <option value="all">All</option>
        </select>
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      <p className="text-muted-foreground text-sm">{total} user(s)</p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Email</TableHead>
            <TableHead>Roles</TableHead>
            <TableHead>Site</TableHead>
            <TableHead>Last sign-in</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {users.map((u) => (
            <TableRow key={u.id}>
              <TableCell>
                <Link href={`/admin/users/${u.id}`} className="font-medium hover:underline">
                  {u.name}
                </Link>
                {!u.isActive && (
                  <Badge variant="outline" className="ml-2">
                    inactive
                  </Badge>
                )}
                {u.kind === "BREAK_GLASS" && (
                  <Badge variant="destructive" className="ml-2">
                    break-glass
                  </Badge>
                )}
              </TableCell>
              <TableCell className="text-muted-foreground">{u.email}</TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-1">
                  {(u.roles.length ? u.roles : ["REQUESTER"]).map((r) => (
                    <Badge key={r} variant="secondary">
                      {ROLE_NAMES[r] ?? r}
                    </Badge>
                  ))}
                </div>
              </TableCell>
              <TableCell>{u.site?.name ?? "—"}</TableCell>
              <TableCell>{formatDateTime(u.lastLoginAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {pages > 1 && (
        <nav className="flex items-center gap-2 text-sm" aria-label="Pages">
          {query.page > 1 && <Link href={`?${qs(query.page - 1)}`}>← Previous</Link>}
          <span className="text-muted-foreground">
            Page {query.page} of {pages}
          </span>
          {query.page < pages && <Link href={`?${qs(query.page + 1)}`}>Next →</Link>}
        </nav>
      )}
    </section>
  );
}
