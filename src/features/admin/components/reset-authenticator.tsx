"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { resetAuthenticatorAction } from "../user-actions";

/** A lost or replaced phone: the person sets up a new authenticator at their next network sign-in. */
export function ResetAuthenticator({ userId, name }: { userId: string; name: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={pending}
        data-testid="reset-authenticator"
        onClick={async () => {
          if (
            !confirm(`Reset ${name}'s authenticator? They're signed out, and set up a new one at their next sign-in.`)
          )
            return;
          setPending(true);
          const res = await resetAuthenticatorAction({ userId });
          setPending(false);
          if (!res.ok) return setError(res.error);
          router.refresh();
        }}
      >
        Reset
      </Button>
      {error && <span className="text-danger text-xs">{error}</span>}
    </>
  );
}
