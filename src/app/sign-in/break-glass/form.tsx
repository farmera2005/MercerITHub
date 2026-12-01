"use client";

import { ArrowLeft, ShieldAlert, Smartphone } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { PasswordInput } from "@/components/auth/password-input";
import { FIRST_VISIT_STEPS, Steps } from "@/components/auth/steps";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";
import { useHydrated } from "@/lib/use-hydrated";

type Step = "password" | "totp" | "backup";

/** Break-glass sign-in: username and password, then a code from the authenticator (or a backup code). */
export function BreakGlassForm({ username, firstVisit = false }: { username?: string; firstVisit?: boolean }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [step, setStep] = useState<Step>("password");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [name, setName] = useState(username ?? "");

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

  async function submitCode(form: FormData) {
    setPending(true);
    setError(undefined);
    const code = String(form.get("code") ?? "").replace(/\s/g, "");
    const res =
      step === "backup"
        ? await authClient.twoFactor.verifyBackupCode({ code })
        : await authClient.twoFactor.verifyTotp({ code });
    setPending(false);
    if (res.error) return setError(res.error.message ?? "That code didn't work.");
    router.replace("/");
    router.refresh();
  }

  const onSubmit = (handler: (f: FormData) => Promise<unknown>) => (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void handler(new FormData(e.currentTarget));
  };

  return (
    <Card className="shadow-lg">
      <CardHeader className="gap-4">
        {firstVisit && <Steps steps={FIRST_VISIT_STEPS} current={2} />}
        <div className="flex items-start gap-3">
          {step === "password" ? (
            <span className="bg-danger-muted text-danger grid size-10 shrink-0 place-items-center rounded-lg">
              <ShieldAlert className="size-5" aria-hidden />
            </span>
          ) : (
            <span className="bg-primary/10 text-primary grid size-10 shrink-0 place-items-center rounded-lg">
              <Smartphone className="size-5" aria-hidden />
            </span>
          )}
          <div className="grid gap-1">
            <CardTitle className="text-xl">
              {step === "password" ? "Emergency access" : step === "totp" ? "Enter your code" : "Use a backup code"}
            </CardTitle>
            <CardDescription>
              {step === "password"
                ? firstVisit
                  ? "Sign in with the account you just created, to start the setup."
                  : "The break-glass admin account, for when Microsoft sign-in isn't available."
                : step === "totp"
                  ? `The 6-digit code your authenticator app shows for ${name || "this account"}.`
                  : "One of the codes you saved when the account was created. Each works once."}
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        {error && (
          <Alert variant="destructive" data-testid="break-glass-error">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {step === "password" ? (
          <form method="post" onSubmit={onSubmit(submitPassword)} className="grid gap-4" key="password">
            <div className="grid gap-1.5">
              <Label htmlFor="username">Username</Label>
              <Input
                id="username"
                name="username"
                autoComplete="username"
                autoCapitalize="off"
                spellCheck={false}
                className="h-10"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus={!username}
                required
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="password">Password</Label>
              <PasswordInput
                id="password"
                name="password"
                autoComplete="current-password"
                autoFocus={!!username}
                required
              />
            </div>
            <Button type="submit" size="lg" disabled={!hydrated || pending}>
              {pending ? "Checking…" : "Continue"}
            </Button>
          </form>
        ) : (
          <form method="post" onSubmit={onSubmit(submitCode)} className="grid gap-4" key={step}>
            <div className="grid gap-1.5">
              <Label htmlFor="code">{step === "totp" ? "Authenticator code" : "Backup code"}</Label>
              <Input
                id="code"
                name="code"
                required
                autoFocus
                autoComplete={step === "totp" ? "one-time-code" : "off"}
                inputMode={step === "totp" ? "numeric" : "text"}
                placeholder={step === "totp" ? "123 456" : "xxxxx-xxxxx"}
                className="h-12 text-center font-mono text-xl tracking-[0.3em] md:text-xl"
              />
            </div>
            <Button type="submit" size="lg" disabled={pending}>
              {pending ? "Checking…" : "Sign in"}
            </Button>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 underline-offset-4 hover:underline"
                onClick={() => {
                  setStep("password");
                  setError(undefined);
                }}
              >
                <ArrowLeft className="size-3.5" aria-hidden /> Back
              </button>
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground underline underline-offset-4"
                onClick={() => {
                  setStep(step === "totp" ? "backup" : "totp");
                  setError(undefined);
                }}
              >
                {step === "totp" ? "Lost your phone? Use a backup code" : "Use the authenticator app instead"}
              </button>
            </div>
          </form>
        )}
        {!firstVisit && step === "password" && (
          <Link href="/sign-in" className="text-muted-foreground text-center text-xs underline underline-offset-4">
            Back to the normal sign-in
          </Link>
        )}
      </CardContent>
    </Card>
  );
}
