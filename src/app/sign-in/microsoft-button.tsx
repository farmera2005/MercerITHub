"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { signInWithMicrosoft } from "@/lib/auth-client";

export function MicrosoftSignInButton() {
  const [pending, setPending] = useState(false);
  return (
    <Button
      size="lg"
      className="w-full"
      disabled={pending}
      data-testid="sign-in-microsoft"
      onClick={async () => {
        setPending(true);
        const res = await signInWithMicrosoft("/");
        if (res?.error) setPending(false);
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
  );
}
