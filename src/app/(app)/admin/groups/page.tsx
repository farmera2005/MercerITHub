import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listGroups } from "@/features/admin/groups";
import { graphConfigured } from "@/features/integrations/entra/graph";
import { formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";
import { adActive, loadAdSettings } from "@/features/integrations/ad/settings";
import { RegisterAdGroupForm } from "./register-ad-form";
import { RegisterGroupForm } from "./register-form";

export const metadata: Metadata = { title: "Groups" };

export default async function GroupsPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.groups")) notFound();
  const [groups, ad] = await Promise.all([listGroups(), loadAdSettings().then(adActive)]);
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Groups</h1>
        <p className="text-muted-foreground text-sm">
          Directory groups the hub knows about. Use them in docs permission overrides (e.g. only IT-Security sees the
          Security shelf). Membership syncs nightly from {ad ? "Active Directory" : "Entra ID"}.
        </p>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Members</TableHead>
            <TableHead>Source</TableHead>
            <TableHead>Last sync</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.length === 0 && (
            <TableRow>
              <TableCell colSpan={4} className="text-muted-foreground">
                No groups registered yet.
              </TableCell>
            </TableRow>
          )}
          {groups.map((g) => (
            <TableRow key={g.id}>
              <TableCell>
                <Link href={`/admin/groups/${g.id}`} className="font-medium hover:underline">
                  {g.name}
                </Link>
                {!g.isActive && (
                  <Badge variant="outline" className="ml-2">
                    inactive
                  </Badge>
                )}
                {g.isAssignmentGroup && (
                  <Badge variant="secondary" className="ml-2">
                    assignment group
                  </Badge>
                )}
              </TableCell>
              <TableCell>{g._count.members}</TableCell>
              <TableCell>
                {g.source === "ENTRA" ? "Entra ID" : g.source === "AD" ? "Active Directory" : "Manual"}
              </TableCell>
              <TableCell>{formatDateTime(g.lastSyncedAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {ad ? <RegisterAdGroupForm /> : <RegisterGroupForm graphConfigured={await graphConfigured()} />}
    </section>
  );
}
