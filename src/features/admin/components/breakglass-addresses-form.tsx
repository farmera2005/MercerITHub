"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { saveBreakGlassAddressesAction } from "../setup-actions";

/** Decision 8: break-glass sign-in only from these addresses. */
export function BreakGlassAddressesForm({
  allowed,
  onServer,
  yourAddress,
}: {
  allowed: string[];
  onServer: boolean;
  yourAddress?: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  async function save(form: FormData) {
    setPending(true);
    setError(undefined);
    setNotice(undefined);
    const res = await saveBreakGlassAddressesAction({
      allowedCidrs: String(form.get("allowedCidrs") ?? "")
        .split(/[\s,;]+/)
        .map((a) => a.trim())
        .filter(Boolean),
    });
    setPending(false);
    if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
    setNotice("Saved.");
    router.refresh();
  }

  return (
    <form
      method="post"
      onSubmit={(e) => {
        e.preventDefault();
        void save(new FormData(e.currentTarget));
      }}
      className="grid max-w-xl gap-3"
      aria-label="Break-glass addresses"
    >
      <div className="grid gap-1.5">
        <Label htmlFor="allowedCidrs">Where the break-glass account may sign in from</Label>
        <Textarea
          id="allowedCidrs"
          name="allowedCidrs"
          rows={3}
          defaultValue={allowed.join("\n")}
          disabled={onServer}
          placeholder="10.10.20.15/32"
        />
        <p className="text-muted-foreground text-xs">
          {onServer
            ? "Set on the server (BREAKGLASS_ALLOWED_CIDRS in .env)."
            : "Admin workstations, one per line (an address, or a range like 10.10.20.0/24). Nobody else even sees the emergency sign-in."}
          {yourAddress && ` Your address now: ${yourAddress}.`}
        </p>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {notice && (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
      {!onServer && (
        <div>
          <Button type="submit" variant="outline" disabled={pending}>
            {pending ? "Saving…" : "Save addresses"}
          </Button>
        </div>
      )}
    </form>
  );
}
