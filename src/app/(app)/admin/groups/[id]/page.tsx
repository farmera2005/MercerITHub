import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { getGroup } from "@/features/admin/groups";
import { formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { NotFoundError } from "@/server/errors";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Group" };

export default async function GroupDetailPage({ params }: PageProps<"/admin/groups/[id]">) {
  const actor = await requireActor();
  if (!can(actor, "admin.groups")) notFound();
  const { id } = await params;
  const group = await getGroup(id).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!group) notFound();
  return (
    <section className="grid gap-4">
      <div>
        <Link href="/admin/groups" className="text-muted-foreground text-sm hover:underline">
          ← Groups
        </Link>
        <h1 className="mt-1 text-xl font-semibold">{group.name}</h1>
        <p className="text-muted-foreground text-sm">
          {group.entraObjectId
            ? `Entra object ID ${group.entraObjectId}`
            : group.adObjectGuid
              ? `AD objectGUID ${group.adObjectGuid}`
              : "Manual group"}{" "}
          · last sync {formatDateTime(group.lastSyncedAt)} · used in {group._count.permissionOverrides} permission
          override(s)
        </p>
      </div>
      <h2 className="font-medium">Members ({group.members.length})</h2>
      <ul className="grid gap-1 text-sm">
        {group.members.map((m) => (
          <li key={m.userId}>
            <Link href={`/admin/users/${m.userId}`} className="hover:underline">
              {m.user.name}
            </Link>{" "}
            <span className="text-muted-foreground">{m.user.email}</span>
            {!m.user.isActive && (
              <Badge variant="outline" className="ml-2">
                inactive
              </Badge>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
