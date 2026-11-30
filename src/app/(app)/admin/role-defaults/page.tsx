import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getRoleDefaults } from "@/features/docs/permissions";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";
import { RoleDefaultsForm } from "./role-defaults-form";

export const metadata: Metadata = { title: "Role defaults" };

export default async function RoleDefaultsPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.roleDefaults")) notFound();
  return (
    <section className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">Role defaults</h1>
        <p className="text-muted-foreground max-w-2xl text-sm">
          What each role may do with docs that have no permission overrides. Shelves, books, chapters and pages with
          their own permissions ignore these. Requesters normally see only shelves that grant them access (Employee
          Help).
        </p>
      </div>
      <RoleDefaultsForm rows={await getRoleDefaults()} />
    </section>
  );
}
