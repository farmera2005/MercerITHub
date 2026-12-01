"use client";

import Link from "next/link";
import { useState } from "react";
import { CopyValue } from "@/components/copy-value";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ClaimResult } from "@/features/admin/first-run";
import { claimInstallAction } from "./actions";

export function ClaimForm() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ClaimResult>();

  async function submit(form: FormData) {
    setPending(true);
    setError(undefined);
    setFieldErrors({});
    const res = await claimInstallAction({
      username: String(form.get("username") ?? ""),
      password: String(form.get("password") ?? ""),
      confirm: String(form.get("confirm") ?? ""),
    });
    setPending(false);
    if (!res.ok) {
      setError(res.error);
      setFieldErrors(res.fieldErrors ?? {});
      return;
    }
    setResult(res.data);
  }

  if (result) {
    return (
      <div className="grid gap-4 text-sm" data-testid="claim-done">
        <p>
          <strong>1. Add it to an authenticator app</strong> (Microsoft Authenticator, Google Authenticator…): scan the
          code, or enter the key by hand.
        </p>
        <div className="flex justify-center rounded-md border bg-white p-2">
          {/* Our own SVG, generated on the server from the TOTP URI. */}
          <div
            className="size-48"
            aria-label="QR code for the authenticator app"
            dangerouslySetInnerHTML={{ __html: result.qrSvg }}
          />
        </div>
        <p>
          Key: <CopyValue value={result.totpSecret} label="totp-secret" />
        </p>
        <p>
          <strong>2. Keep the backup codes</strong> in your password vault. Each works once if the authenticator is
          lost. They aren&apos;t shown again.
        </p>
        <ul className="bg-muted grid grid-cols-2 gap-1 rounded-md p-3 font-mono text-xs" data-testid="backup-codes">
          {result.backupCodes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <p className="text-muted-foreground text-xs">
          Emergency sign-in works only from your current address ({result.allowedFrom}) to start with. You can add
          others during setup.
        </p>
        <Button asChild data-testid="claim-continue">
          <Link href={`/sign-in/break-glass?username=${encodeURIComponent(result.username)}`}>
            3. Sign in and start the setup
          </Link>
        </Button>
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit(new FormData(e.currentTarget));
      }}
      className="grid gap-4"
      aria-label="Create the admin account"
    >
      <div className="grid gap-1.5">
        <Label htmlFor="username">Username</Label>
        <Input id="username" name="username" defaultValue="admin" autoComplete="username" required />
        {fieldErrors.username && <p className="text-destructive text-xs">{fieldErrors.username}</p>}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="password">Password</Label>
        <Input id="password" name="password" type="password" autoComplete="new-password" minLength={14} required />
        <p className="text-muted-foreground text-xs">At least 14 characters. Keep it in the password vault.</p>
        {fieldErrors.password && <p className="text-destructive text-xs">{fieldErrors.password}</p>}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="confirm">Password again</Label>
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
        {fieldErrors.confirm && <p className="text-destructive text-xs">{fieldErrors.confirm}</p>}
      </div>
      {error && !Object.keys(fieldErrors).length && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? "Creating…" : "Create the admin account"}
      </Button>
    </form>
  );
}
