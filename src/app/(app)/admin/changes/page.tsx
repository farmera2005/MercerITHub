import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  BlackoutWindowsEditor,
  ChangeSettingsForm,
  RiskQuestionsEditor,
  StandardTemplatesEditor,
} from "@/features/tickets/components/admin/changes-editor";
import { toLocalInput } from "@/features/tickets/change-rules";
import { getChangeConfig } from "@/features/tickets/service/change-config";
import { listServices } from "@/features/tickets/service/config";
import { BUSINESS_TZ, formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Changes" };

/** Admin → Changes (PLAN.md §13.1 H–J). */
export default async function AdminChangesPage() {
  const actor = await requireActor();
  if (!can(actor, "changes.configure")) notFound();
  const [c, services] = await Promise.all([getChangeConfig(), listServices()]);
  const serviceRefs = services.filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name }));
  return (
    <div className="grid gap-10">
      <div>
        <h1 className="text-xl font-semibold">Changes</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          Who approves changes, how risky a change is, the changes that need no approval, and the times no change should
          happen in.
        </p>
      </div>
      <ChangeSettingsForm
        groups={c.directoryGroups}
        books={c.books}
        approvalGroupId={c.approvalGroupId}
        knownErrorBookId={c.knownErrorBookId}
      />
      <RiskQuestionsEditor value={c.riskQuestions} />
      <StandardTemplatesEditor templates={c.templates} services={serviceRefs} />
      <BlackoutWindowsEditor
        timezone={BUSINESS_TZ}
        services={serviceRefs}
        blackouts={c.blackouts.map((b) => ({
          id: b.id,
          name: b.name,
          startsAt: toLocalInput(b.startsAt, BUSINESS_TZ),
          endsAt: toLocalInput(b.endsAt, BUSINESS_TZ),
          blocking: b.blocking,
          reason: b.reason,
          services: b.services,
          when: `${formatDateTime(b.startsAt)} – ${formatDateTime(b.endsAt)}`,
        }))}
      />
    </div>
  );
}
