import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ResetAuthenticator } from "@/features/admin/components/reset-authenticator";
import { getUserDetail } from "@/features/admin/users";
import { formatDateTime, ROLE_NAMES } from "@/lib/format";
import { can } from "@/server/authz";
import { NotFoundError } from "@/server/errors";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "User" };

export default async function UserDetailPage({ params }: PageProps<"/admin/users/[id]">) {
  const actor = await requireActor();
  if (!can(actor, "admin.users")) notFound();
  const { id } = await params;
  const detail = await getUserDetail(id).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!detail) notFound();
  const { user, recentEvents } = detail;
  const fields: Array<[string, React.ReactNode]> = [
    ["Email", user.email],
    [
      "Kind",
      user.kind === "BREAK_GLASS"
        ? "Break-glass admin"
        : [user.adObjectGuid && "Active Directory", user.entraObjectId && "Entra ID"].filter(Boolean).join(" + ") ||
          "Directory",
    ],
    [
      "Authenticator",
      user.authenticator ? (
        <span className="flex flex-wrap items-center gap-2">
          Set up {formatDateTime(user.authenticator.createdAt)}
          {can(actor, "admin.resetAuthenticator") && <ResetAuthenticator userId={user.id} name={user.name} />}
        </span>
      ) : (
        "—"
      ),
    ],
    ["Status", user.isActive ? "Active" : "Inactive"],
    ["Job title", user.jobTitle ?? "—"],
    ["Department", user.department ?? "—"],
    ["Office location", user.officeLocation ?? "—"],
    ["Site", user.site?.name ?? "—"],
    ["Manager", user.manager ? <Link href={`/admin/users/${user.manager.id}`}>{user.manager.name}</Link> : "—"],
    ["Last sign-in", formatDateTime(user.lastLoginAt)],
    ["Last directory sync", formatDateTime(user.lastSyncedAt)],
  ];

  return (
    <section className="grid gap-4">
      <div>
        <Link href="/admin/users" className="text-muted-foreground text-sm hover:underline">
          ← Users
        </Link>
        <h1 className="mt-1 text-xl font-semibold">{user.name}</h1>
        <div className="mt-2 flex flex-wrap gap-1">
          {(user.roles.length ? user.roles : ["REQUESTER"]).map((r) => (
            <Badge key={r} variant="secondary">
              {ROLE_NAMES[r] ?? r}
            </Badge>
          ))}
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Profile</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[10rem_1fr] gap-y-2 text-sm">
              {fields.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Groups</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            {user.groupMembers.length === 0 ? (
              <p className="text-muted-foreground">Not in any registered group.</p>
            ) : (
              <ul className="grid gap-1">
                {user.groupMembers.map((m) => (
                  <li key={m.groupId}>
                    <Link href={`/admin/groups/${m.groupId}`} className="hover:underline">
                      {m.group.name}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Recent activity</CardTitle>
        </CardHeader>
        <CardContent className="text-sm">
          <ul className="grid gap-1">
            {recentEvents.map((e) => (
              <li key={e.id} className="flex min-w-0 gap-3">
                <span className="text-muted-foreground w-44 shrink-0">{formatDateTime(e.occurredAt)}</span>
                <span className="font-mono text-xs">{e.action}</span>
                <span className="text-muted-foreground truncate">{e.summary}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </section>
  );
}
