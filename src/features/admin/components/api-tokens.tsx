"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CopyValue } from "@/components/copy-value";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateTime } from "@/lib/format";
import { createApiTokenAction, revokeApiTokenAction } from "../api-token-actions";
import { API_SCOPES, type ApiScope } from "../schemas";

type Row = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  createdBy: string;
};

export function ApiTokens({ rows }: { rows: Row[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ApiScope[]>(["tickets:read"]);
  const [expires, setExpires] = useState("365");
  const [created, setCreated] = useState<{ token: string; name: string }>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  return (
    <div className="grid max-w-3xl gap-8">
      <form
        method="post"
        aria-label="New API token"
        className="grid gap-4 rounded-lg border p-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setPending(true);
          setError(undefined);
          const res = await createApiTokenAction({
            name,
            scopes,
            expiresInDays: expires ? Number(expires) : null,
          });
          setPending(false);
          if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
          setCreated({ token: res.data.token, name });
          setName("");
          router.refresh();
        }}
      >
        <h2 className="font-medium">New token</h2>
        <div className="grid gap-1.5">
          <Label htmlFor="token-name">What uses it</Label>
          <Input id="token-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="SolarWinds" />
        </div>
        <fieldset className="grid gap-1.5">
          <legend className="mb-1 text-sm font-medium">What it may do</legend>
          {API_SCOPES.map((s) => (
            <label key={s.id} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-primary mt-0.5 size-4"
                checked={scopes.includes(s.id)}
                onChange={(e) => setScopes((x) => (e.target.checked ? [...x, s.id] : x.filter((y) => y !== s.id)))}
              />
              <span>
                <code className="text-xs">{s.id}</code> {s.label}
              </span>
            </label>
          ))}
        </fieldset>
        <div className="grid gap-1.5">
          <Label htmlFor="token-expires">Stops working</Label>
          <select
            id="token-expires"
            className="border-input bg-background h-9 w-56 rounded-md border px-3 text-sm"
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
          >
            <option value="90">In 90 days</option>
            <option value="365">In a year</option>
            <option value="">When revoked</option>
          </select>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div>
          <Button type="submit" disabled={pending} data-testid="create-token">
            {pending ? "Creating…" : "Create token"}
          </Button>
        </div>
      </form>

      {created && (
        <Alert data-testid="new-token">
          <AlertDescription className="grid gap-2">
            <span>
              The token for <strong>{created.name}</strong>. Copy it now: it isn&apos;t shown again. Send it as{" "}
              <code>Authorization: Bearer …</code>.
            </span>
            <CopyValue value={created.token} label="api-token" />
          </AlertDescription>
        </Alert>
      )}

      <section className="grid gap-2" aria-label="Tokens">
        <h2 className="font-medium">Tokens</h2>
        {rows.length === 0 && <p className="text-muted-foreground text-sm">None yet.</p>}
        <ul className="grid gap-2" data-testid="api-tokens">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3 text-sm">
              <span className="font-medium">{r.name}</span>
              <code className="text-muted-foreground text-xs">ith_{r.prefix}_…</code>
              <span className="text-muted-foreground text-xs">{r.scopes.join(", ")}</span>
              <span className="text-muted-foreground ml-auto text-xs">
                {r.revokedAt
                  ? `revoked ${formatDateTime(r.revokedAt)}`
                  : `${r.lastUsedAt ? `last used ${formatDateTime(r.lastUsedAt)}` : "never used"}${
                      r.expiresAt ? ` · expires ${formatDateTime(r.expiresAt)}` : ""
                    }`}
              </span>
              {!r.revokedAt && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-danger"
                  onClick={async () => {
                    if (!confirm(`Revoke "${r.name}"? Anything using it stops working.`)) return;
                    await revokeApiTokenAction({ id: r.id });
                    router.refresh();
                  }}
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
