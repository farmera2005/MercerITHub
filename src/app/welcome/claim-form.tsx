"use client";

import { Check, Circle, Copy, Download, Info, KeyRound, ShieldCheck, Smartphone } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { PasswordInput } from "@/components/auth/password-input";
import { FIRST_VISIT_STEPS, Steps } from "@/components/auth/steps";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ClaimResult } from "@/features/admin/first-run";
import { useHydrated } from "@/lib/use-hydrated";
import { cn } from "@/lib/utils";
import { claimInstallAction } from "./actions";

const MIN_PASSWORD = 14;

/** First visit to a new install: create the admin account, then add it to an authenticator app. */
export function ClaimForm({ appName }: { appName: string }) {
  const [result, setResult] = useState<ClaimResult>();
  return result ? <AuthenticatorStep result={result} /> : <AccountStep appName={appName} onDone={setResult} />;
}

function AccountStep({ appName, onDone }: { appName: string; onDone: (r: ClaimResult) => void }) {
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");

  async function submit(form: FormData) {
    setPending(true);
    setError(undefined);
    setFieldErrors({});
    const res = await claimInstallAction({
      username: String(form.get("username") ?? ""),
      password: String(form.get("password") ?? ""),
      confirm: String(form.get("confirm") ?? ""),
    });
    setPending(false);
    if (!res.ok) {
      setError(res.error);
      setFieldErrors(res.fieldErrors ?? {});
      return;
    }
    onDone(res.data);
  }

  return (
    <Card className="mx-auto max-w-md shadow-lg">
      <CardHeader className="gap-4">
        <Steps steps={FIRST_VISIT_STEPS} current={0} />
        <div className="grid gap-1.5">
          <CardTitle className="text-xl">Welcome to {appName}</CardTitle>
          <CardDescription>
            You&apos;re the first one here, so you create the admin account. Then the setup wizard walks you through the
            rest.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <form
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(new FormData(e.currentTarget));
          }}
          className="grid gap-5"
          aria-label="Create the admin account"
        >
          <div className="grid gap-1.5">
            <Label htmlFor="username">Username</Label>
            <Input
              id="username"
              name="username"
              defaultValue="admin"
              autoComplete="username"
              autoCapitalize="off"
              spellCheck={false}
              required
              className="h-10"
              aria-invalid={!!fieldErrors.username || undefined}
            />
            {fieldErrors.username ? (
              <p className="text-destructive text-xs">{fieldErrors.username}</p>
            ) : (
              <p className="text-muted-foreground text-xs">Letters, digits and . _ - (you type it when signing in).</p>
            )}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="password">Password</Label>
            <PasswordInput
              id="password"
              name="password"
              autoComplete="new-password"
              minLength={MIN_PASSWORD}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={!!fieldErrors.password || undefined}
              aria-describedby="password-rules"
            />
            {fieldErrors.password && <p className="text-destructive text-xs">{fieldErrors.password}</p>}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="confirm">Password again</Label>
            <PasswordInput
              id="confirm"
              name="confirm"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              aria-invalid={!!fieldErrors.confirm || undefined}
              aria-describedby="password-rules"
            />
            {fieldErrors.confirm && <p className="text-destructive text-xs">{fieldErrors.confirm}</p>}
          </div>

          <ul id="password-rules" className="bg-muted/60 grid gap-1.5 rounded-md px-3 py-2.5 text-xs">
            <Rule met={password.length >= MIN_PASSWORD}>
              At least {MIN_PASSWORD} characters{password ? ` (${password.length} so far)` : ""}
            </Rule>
            <Rule met={password.length > 0 && password === confirm}>Both passwords match</Rule>
            <li className="text-muted-foreground flex gap-2">
              <KeyRound className="mt-px size-3.5 shrink-0" aria-hidden />
              Keep it in the password vault: it&apos;s for emergencies, so you won&apos;t type it often.
            </li>
          </ul>

          {error && !Object.keys(fieldErrors).length && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <Button type="submit" size="lg" disabled={!hydrated || pending}>
            {pending ? "Creating…" : "Create the admin account"}
          </Button>

          <p className="text-muted-foreground flex gap-2 text-xs">
            <Info className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>
              This is the emergency (break-glass) account: a password plus an authenticator app. Once Microsoft sign-in
              is set up, everyone signs in with Microsoft and this account is kept for emergencies.
            </span>
          </p>
        </form>
      </CardContent>
    </Card>
  );
}

function Rule({ met, children }: { met: boolean; children: ReactNode }) {
  return (
    <li className={cn("flex gap-2", met ? "text-primary" : "text-muted-foreground")}>
      {met ? (
        <Check className="mt-px size-3.5 shrink-0" aria-label="Done:" />
      ) : (
        <Circle className="mt-px size-3.5 shrink-0" aria-label="Not yet:" />
      )}
      <span>{children}</span>
    </li>
  );
}

function AuthenticatorStep({ result }: { result: ClaimResult }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const codesText = result.backupCodes.join("\n");

  async function copyCodes() {
    try {
      await navigator.clipboard.writeText(codesText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // The clipboard needs HTTPS in most browsers; the codes stay selectable, and Download works.
    }
  }

  function downloadCodes() {
    const text = `IT Hub emergency (break-glass) account "${result.username}": backup codes.\nEach works once, instead of an authenticator code.\n\n${codesText}\n`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    a.download = "ithub-backup-codes.txt";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <Card className="shadow-lg" data-testid="claim-done">
      <CardHeader className="gap-4">
        <Steps steps={FIRST_VISIT_STEPS} current={1} />
        <div className="grid gap-1.5">
          <CardTitle className="text-xl">Add the account to an authenticator app</CardTitle>
          <CardDescription>
            The account <strong className="text-foreground">{result.username}</strong> is created. Signing in also asks
            for a code from an authenticator app, so set that up now.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-6">
        <section className="grid items-center gap-5 sm:grid-cols-[auto_minmax(0,1fr)]">
          <div className="mx-auto rounded-lg border bg-white p-2 shadow-xs">
            {/* Our own SVG, generated on the server from the TOTP URI. */}
            <div
              className="size-44"
              aria-label="QR code for the authenticator app"
              dangerouslySetInnerHTML={{ __html: result.qrSvg }}
            />
          </div>
          <ol className="grid gap-3 text-sm">
            <li className="flex gap-3">
              <StepNumber n={1} />
              <span>
                Open <strong>Microsoft Authenticator</strong> (or Google Authenticator, 1Password…) on your phone.
              </span>
            </li>
            <li className="flex gap-3">
              <StepNumber n={2} />
              <span>
                Add an account (in Microsoft Authenticator: <em>Other account</em>) and scan this code.
              </span>
            </li>
            <li className="flex gap-3">
              <StepNumber n={3} />
              <span className="grid min-w-0 gap-1">
                <span>Can&apos;t scan it? Enter this key instead:</span>
                <SetupKey value={result.totpSecret} />
              </span>
            </li>
          </ol>
        </section>

        <section className="grid gap-3 rounded-lg border p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="grid gap-0.5">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                <ShieldCheck className="text-primary size-4" aria-hidden /> Backup codes
              </h2>
              <p className="text-muted-foreground text-xs">
                Each works once if the phone is lost. They aren&apos;t shown again: keep them in the password vault.
              </p>
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="outline" size="sm" onClick={copyCodes}>
                {copied ? <Check aria-hidden /> : <Copy aria-hidden />} {copied ? "Copied" : "Copy"}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={downloadCodes}>
                <Download aria-hidden /> Download
              </Button>
            </div>
          </div>
          <ul
            className="bg-muted/60 grid grid-cols-2 gap-x-6 gap-y-1 rounded-md p-3 font-mono text-sm sm:grid-cols-3"
            data-testid="backup-codes"
          >
            {result.backupCodes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-primary size-4"
              checked={saved}
              onChange={(e) => setSaved(e.target.checked)}
              data-testid="codes-saved"
            />
            I&apos;ve saved the backup codes somewhere safe
          </label>
        </section>

        <div className="grid gap-3">
          <Button asChild size="lg" className={cn(!saved && "pointer-events-none opacity-50")}>
            <Link
              href={`/sign-in/break-glass?username=${encodeURIComponent(result.username)}&first=1`}
              aria-disabled={!saved}
              tabIndex={saved ? undefined : -1}
              data-testid="claim-continue"
            >
              <Smartphone aria-hidden /> Continue: sign in with the authenticator
            </Link>
          </Button>
          <p className="text-muted-foreground text-center text-xs">
            Emergency sign-in works only from your current address ({result.allowedFrom}) to start with. You can add
            others during setup.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

/** The authenticator key in groups of four, to read and type; Copy gives it without spaces. */
function SetupKey({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="bg-muted/60 flex items-start gap-2 rounded-md border px-2.5 py-1.5">
      <code className="min-w-0 flex-1 text-xs leading-5 tracking-wide break-words" data-testid="copy-totp-secret">
        {value.match(/.{1,4}/g)?.join(" ")}
      </code>
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground mt-0.5 shrink-0"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            // The clipboard needs HTTPS in most browsers; the key stays selectable.
          }
        }}
      >
        {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
        <span className="sr-only">Copy the key</span>
      </button>
    </span>
  );
}

function StepNumber({ n }: { n: number }) {
  return (
    <span className="bg-primary/10 text-primary grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold">
      {n}
    </span>
  );
}
