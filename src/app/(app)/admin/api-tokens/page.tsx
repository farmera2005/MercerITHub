import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { listApiTokens } from "@/features/admin/api-tokens";
import { ApiTokens } from "@/features/admin/components/api-tokens";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "API tokens" };

/** Admin → API tokens: scoped tokens for integrations (the API is at /api/v1, documented in openapi.json). */
export default async function ApiTokensPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.apiTokens")) notFound();
  const rows = await listApiTokens(actor);
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">API tokens</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          For other systems that use IT Hub&apos;s API (<code>/api/v1</code>, described at{" "}
          <a href="/api/v1/openapi.json" className="underline">
            /api/v1/openapi.json
          </a>
          ). Each token can only do what its scopes allow.
        </p>
      </div>
      <ApiTokens
        rows={rows.map((r) => ({
          id: r.id,
          name: r.name,
          prefix: r.tokenPrefix,
          scopes: r.scopes,
          expiresAt: r.expiresAt?.toISOString() ?? null,
          revokedAt: r.revokedAt?.toISOString() ?? null,
          lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
          createdAt: r.createdAt.toISOString(),
          createdBy: r.createdBy.name,
        }))}
      />
    </div>
  );
}
