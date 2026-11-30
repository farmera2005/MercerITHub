import { notFound } from "next/navigation";
import type { Actor } from "@/server/actor";
import { can, type DocRef } from "@/server/authz";
import { getPermissionsView } from "../permissions";
import { Breadcrumbs, type Crumb } from "./breadcrumbs";
import { PermissionsEditor } from "./permissions-editor";

/** The Permissions tab of a shelf, book, chapter or page. */
export async function PermissionsScreen({
  actor,
  entity,
  title,
  crumbs,
}: {
  actor: Actor;
  entity: DocRef;
  title: string;
  crumbs: Crumb[];
}) {
  if (!can(actor, "docs.managePermissions")) notFound();
  const view = await getPermissionsView(actor, entity);
  return (
    <main className="mx-auto grid max-w-3xl gap-4 p-6">
      <Breadcrumbs items={[...crumbs, { label: "Permissions" }]} />
      <h1 className="text-xl font-semibold">Permissions: {title}</h1>
      <PermissionsEditor entity={entity as never} {...view} />
    </main>
  );
}
