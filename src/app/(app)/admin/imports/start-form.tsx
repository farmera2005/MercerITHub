"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { startBookStackImportAction } from "@/features/integrations/bookstack/actions";

/**
 * Starts a BookStack import. The token goes to the server once and is wiped when the job ends.
 * `stayOnPage` (the setup wizard): confirm and stay, instead of opening the import's report.
 */
export function StartImportForm({ stayOnPage = false }: { stayOnPage?: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [started, setStarted] = useState<string>();
  const [pending, setPending] = useState(false);

  async function submit(form: FormData) {
    setPending(true);
    setError(undefined);
    const res = await startBookStackImportAction({
      baseUrl: String(form.get("baseUrl") ?? "").trim(),
      tokenId: String(form.get("tokenId") ?? ""),
      tokenSecret: String(form.get("tokenSecret") ?? ""),
      dryRun: form.get("dryRun") === "on",
    });
    setPending(false);
    if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
    if (!stayOnPage) return router.push(res.data.url);
    setStarted(res.data.url);
    router.refresh();
  }

  return (
    <form
      method="post"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(new FormData(e.currentTarget));
      }}
      className="grid max-w-xl gap-4 rounded-lg border p-4"
      aria-label="Start a BookStack import"
    >
      <div className="grid gap-2">
        <Label htmlFor="baseUrl">BookStack address</Label>
        <Input id="baseUrl" name="baseUrl" type="url" placeholder="https://docs.mercerlandmark.com" required />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="tokenId">API token ID</Label>
          <Input id="tokenId" name="tokenId" autoComplete="off" required />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="tokenSecret">API token secret</Label>
          <Input id="tokenSecret" name="tokenSecret" type="password" autoComplete="off" required />
        </div>
      </div>
      <p className="text-muted-foreground text-xs">
        Create the token in BookStack under your profile → API tokens, as a user whose role can access the API and see
        everything. It&apos;s stored encrypted only while the import runs.
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="dryRun" defaultChecked className="size-4" />
        Dry run (read and convert everything, change nothing)
      </label>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {started && (
        <Alert data-testid="import-started">
          <AlertDescription>
            <span>
              Started. It runs in the background; follow it and read its report in{" "}
              <Link href={started} className="underline">
                Admin → Imports
              </Link>
              .
            </span>
          </AlertDescription>
        </Alert>
      )}
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Starting…" : "Start import"}
        </Button>
      </div>
    </form>
  );
}
