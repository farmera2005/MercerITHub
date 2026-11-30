import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { listTemplates } from "@/features/docs/service/templates";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Page templates" };

export default async function TemplatesPage() {
  const actor = await requireActor();
  if (!can(actor, "docs.manageTemplates")) notFound();
  const templates = await listTemplates(false);
  return (
    <main className="mx-auto grid max-w-3xl gap-4 p-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Page templates</h1>
        <Button asChild size="sm">
          <Link href="/templates/new">
            <Plus /> New template
          </Link>
        </Button>
      </div>
      <ul className="grid gap-2">
        {templates.map((t) => (
          <li key={t.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div>
              <Link href={`/templates/${t.id}`} className="font-medium hover:underline">
                {t.name}
              </Link>
              {t.isBuiltIn && (
                <Badge variant="secondary" className="ml-2">
                  built-in
                </Badge>
              )}
              {!t.isActive && (
                <Badge variant="outline" className="ml-2">
                  inactive
                </Badge>
              )}
              {t.description && <p className="text-muted-foreground text-sm">{t.description}</p>}
            </div>
          </li>
        ))}
      </ul>
    </main>
  );
}
