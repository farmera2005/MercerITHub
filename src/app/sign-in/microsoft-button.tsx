"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { signInWithMicrosoft } from "@/lib/auth-client";

/** Why sign-in couldn't start, in words for the person at the keyboard. */
function explain(error: { code?: string; message?: string; statusText?: string }, appUrl: string): string {
  switch (error.code) {
    case "PROVIDER_NOT_FOUND":
      return "The server can't reach Microsoft right now, so sign-in can't start. Try again in a minute; if it keeps happening, contact IT.";
    case "INVALID_ORIGIN":
      return `This page was opened at a different address. Open ${appUrl} and sign in there.`;
    case "MICROSOFT_ELSEWHERE":
      return error.message ?? "Sign in with Microsoft at IT Hub's internet address.";
    default:
      return `Sign-in couldn't start (${error.message || error.statusText || "unknown error"}). Try again; if it keeps happening, contact IT.`;
  }
}

function MicrosoftLogo() {
  return (
    <svg viewBox="0 0 21 21" className="size-4" aria-hidden>
      <rect x="1" y="1" width="9" height="9" fill="#f25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
      <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

/**
 * Signs in with Microsoft here, or, with `elsewhere`, sends people to the internet address to do
 * it there (remote access, decision 44). `autoStart`: the page was opened from that link.
 */
export function MicrosoftSignInButton({
  appUrl,
  elsewhere,
  autoStart,
}: {
  appUrl: string;
  elsewhere?: string;
  autoStart?: boolean;
}) {
  const [pending, setPending] = useState(!!autoStart);
  const [problem, setProblem] = useState<string>();
  const started = useRef(false);

  async function go() {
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
  }

  useEffect(() => {
    if (!autoStart || elsewhere || started.current) return;
    started.current = true;
    void go();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
  }, [autoStart, elsewhere]);

  if (elsewhere) {
    const host = new URL(elsewhere).host;
    return (
      <div className="grid gap-2">
        <Button asChild size="lg" className="w-full">
          <a href={new URL("/sign-in?with=microsoft", elsewhere).href} data-testid="sign-in-microsoft">
            <MicrosoftLogo />
            Sign in with Microsoft
          </a>
        </Button>
        <p className="text-muted-foreground text-center text-xs" data-testid="sign-in-microsoft-elsewhere">
          You&apos;ll continue at {host}.
        </p>
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      <Button
        size="lg"
        className="w-full"
        disabled={pending}
        data-testid="sign-in-microsoft"
        onClick={() => {
          setPending(true);
          setProblem(undefined);
          void go();
        }}
      >
        <MicrosoftLogo />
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
