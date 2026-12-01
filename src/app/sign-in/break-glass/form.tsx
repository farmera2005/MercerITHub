"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";

export function BreakGlassForm({ username }: { username?: string }) {
  const router = useRouter();
  const [step, setStep] = useState<"password" | "totp">("password");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  async function submitPassword(form: FormData) {
    setPending(true);
    setError(undefined);
    const res = await authClient.signIn.username({
      username: String(form.get("username") ?? ""),
      password: String(form.get("password") ?? ""),
    });
    setPending(false);
    if (res.error) return setError(res.error.message ?? "Sign-in failed.");
    if (res.data && "twoFactorRedirect" in res.data && res.data.twoFactorRedirect) return setStep("totp");
    setError("This account has no authenticator set up and can't sign in.");
  }

  async function submitTotp(form: FormData) {
    setPending(true);
    setError(undefined);
    const res = await authClient.twoFactor.verifyTotp({ code: String(form.get("code") ?? "").replace(/\s/g, "") });
    setPending(false);
    if (res.error) return setError(res.error.message ?? "That code didn't work.");
    router.replace("/");
    router.refresh();
  }

  return (
    <div className="grid gap-4">
      {error && (
        <Alert variant="destructive" data-testid="break-glass-error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {step === "password" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitPassword(new FormData(e.currentTarget));
          }}
          className="grid gap-3"
        >
          <div className="grid gap-1.5">
            <Label htmlFor="username">Username</Label>
            <Input id="username" name="username" autoComplete="username" defaultValue={username} required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="password">Password</Label>
            <Input id="password" name="password" type="password" autoComplete="current-password" required />
          </div>
          <Button type="submit" disabled={pending}>
            Continue
          </Button>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitTotp(new FormData(e.currentTarget));
          }}
          className="grid gap-3"
        >
          <div className="grid gap-1.5">
            <Label htmlFor="code">Authenticator code</Label>
            <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" required autoFocus />
          </div>
          <Button type="submit" disabled={pending}>
            Sign in
          </Button>
        </form>
      )}
    </div>
  );
}
