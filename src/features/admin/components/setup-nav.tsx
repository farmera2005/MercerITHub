"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { SetupStep } from "../schemas";
import { recordSetupStepAction } from "../setup-actions";

/**
 * Back / Skip / Continue for a wizard step. Continue and Skip record the step's outcome
 * (shown in the step list and on the Finish page) before moving on.
 */
export function SetupNav({
  step,
  prevHref,
  nextHref,
  canContinue = true,
  continueHint,
}: {
  step?: SetupStep;
  prevHref?: string;
  nextHref: string;
  canContinue?: boolean;
  continueHint?: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<"done" | "skipped">();
  const [error, setError] = useState<string>();

  async function go(outcome: "done" | "skipped") {
    setError(undefined);
    if (step) {
      setPending(outcome);
      const res = await recordSetupStepAction({ step, outcome });
      setPending(undefined);
      if (!res.ok) return setError(res.error);
    }
    router.push(nextHref);
  }

  return (
    <div className="grid gap-2 border-t pt-4">
      <div className="flex flex-wrap items-center gap-2">
        {prevHref && (
          <Button asChild variant="ghost">
            <Link href={prevHref}>Back</Link>
          </Button>
        )}
        <div className="ml-auto flex gap-2">
          {step && (
            <Button type="button" variant="outline" disabled={!!pending} onClick={() => go("skipped")}>
              {pending === "skipped" ? "Skipping…" : "Skip for now"}
            </Button>
          )}
          <Button
            type="button"
            disabled={!canContinue || !!pending}
            onClick={() => go("done")}
            data-testid="setup-continue"
          >
            {pending === "done" ? "Saving…" : "Continue"}
          </Button>
        </div>
      </div>
      {!canContinue && continueHint && <p className="text-muted-foreground text-right text-xs">{continueHint}</p>}
      {error && <p className="text-destructive text-right text-sm">{error}</p>}
    </div>
  );
}
