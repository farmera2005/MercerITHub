"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { finishSetupAction } from "../setup-actions";

/**
 * Finishes the wizard. Turning off break-glass is offered only once someone has signed in with
 * Microsoft as an Admin, so nobody locks themselves out.
 */
export function FinishSetupForm({
  canDisableBreakGlass,
  signedInWithBreakGlass,
  continueAt,
}: {
  canDisableBreakGlass: boolean;
  signedInWithBreakGlass: boolean;
  /** The HTTPS address, which becomes the only one when setup is finished: sign in again there. */
  continueAt?: string;
}) {
  const router = useRouter();
  const [disable, setDisable] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function finish() {
    setPending(true);
    setError(undefined);
    const res = await finishSetupAction({ disableBreakGlass: disable });
    setPending(false);
    if (!res.ok) return setError(res.error);
    // From now on only the address works, with its own (secure) session cookies: sign in there.
    if (continueAt) return window.location.assign(new URL("/sign-in", continueAt).href);
    // Turning break-glass off ends this session too when it's the break-glass one.
    router.push(disable && signedInWithBreakGlass ? "/sign-in" : "/");
    router.refresh();
  }

  return (
    <div className="grid gap-4">
      {canDisableBreakGlass && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-4"
            checked={disable}
            onChange={(e) => setDisable(e.target.checked)}
            data-testid="disable-breakglass"
          />
          <span>
            Turn off the break-glass account now.{" "}
            <span className="text-muted-foreground">
              Or keep it for emergencies, such as Microsoft being down: it only works from the allowed addresses and
              every use is logged.
              {signedInWithBreakGlass && " You're signed in with it, so you'll be signed out."}
            </span>
          </span>
        </label>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div>
        <Button type="button" onClick={finish} disabled={pending} data-testid="finish-setup">
          {pending ? "Finishing…" : "Finish setup"}
        </Button>
      </div>
    </div>
  );
}
