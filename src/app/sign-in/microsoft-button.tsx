"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { signInWithMicrosoft } from "@/lib/auth-client";

/** Why sign-in couldn't start, in words for the person at the keyboard. */
function explain(error: { code?: string; message?: string; statusText?: string }, appUrl: string): string {
  switch (error.code) {
    case "PROVIDER_NOT_FOUND":
      return "The server can't reach Microsoft right now, so sign-in can't start. Try again in a minute; if it keeps happening, contact IT.";
    case "INVALID_ORIGIN":
      return `This page was opened at a different address. Open ${appUrl} and sign in there.`;
    default:
      return `Sign-in couldn't start (${error.message || error.statusText || "unknown error"}). Try again; if it keeps happening, contact IT.`;
  }
}

export function MicrosoftSignInButton({ appUrl }: { appUrl: string }) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  return (
    <div className="grid gap-2">
      <Button
        size="lg"
        className="w-full"
        disabled={pending}
        data-testid="sign-in-microsoft"
        onClick={async () => {
          setPending(true);
          setProblem(undefined);
          try {
            const res = await signInWithMicrosoft("/");
            // On success the client is already redirecting to Microsoft; stay "pending".
            if (res?.error) {
              setProblem(explain(res.error, appUrl));
              setPending(false);
            }
          } catch {
            setProblem("Couldn't reach IT Hub. Check your connection and try again.");
            setPending(false);
          }
        }}
      >
        <svg viewBox="0 0 21 21" className="size-4" aria-hidden>
          <rect x="1" y="1" width="9" height="9" fill="#f25022" />
          <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
          <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
          <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
        </svg>
        {pending ? "Redirecting…" : "Sign in with Microsoft"}
      </Button>
      {problem && (
        <p role="alert" data-testid="sign-in-problem" className="text-destructive text-center text-sm">
          {problem}
        </p>
      )}
    </div>
  );
}
