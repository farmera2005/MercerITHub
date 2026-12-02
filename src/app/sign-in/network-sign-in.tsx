"use client";

import { AlertCircle, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { PasswordInput } from "@/components/auth/password-input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useHydrated } from "@/lib/use-hydrated";

type Step = { kind: "password" } | { kind: "totp" } | { kind: "enroll"; qrSvg: string; secret: string };

type Result = { ok: boolean; data: Record<string, unknown> };

async function post(path: string, body: unknown): Promise<Result> {
  try {
    const res = await fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, data };
  } catch {
    return { ok: false, data: { message: "Couldn't reach IT Hub. Check your connection and try again." } };
  }
}

const message = (data: Record<string, unknown>) =>
  typeof data.message === "string" && data.message ? data.message : "Sign-in failed. Try again, or contact IT.";

/**
 * Signing in with the network (Active Directory) account (decision 34): the password, then, for
 * IT staff and Admins, a code from IT Hub's authenticator, set up here the first time.
 */
export function NetworkSignIn({ callbackUrl = "/" }: { callbackUrl?: string }) {
  const hydrated = useHydrated();
  const [step, setStep] = useState<Step>({ kind: "password" });
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  const signedIn = () => window.location.assign(callbackUrl);

  async function submitPassword() {
    setPending(true);
    setError(undefined);
    const { ok, data } = await post("/sign-in/ldap", { username, password });
    setPending(false);
    setPassword("");
    if (!ok) return setError(message(data));
    if (data.status === "signed_in") return signedIn();
    if (data.status === "enroll")
      return setStep({ kind: "enroll", qrSvg: String(data.qrSvg), secret: String(data.secret) });
    setStep({ kind: "totp" });
  }

  async function submitCode() {
    setPending(true);
    setError(undefined);
    const { ok, data } = await post("/sign-in/ldap/code", { code });
    setPending(false);
    setCode("");
    if (ok) return signedIn();
    setError(message(data));
    if (data.code === "expired") setStep({ kind: "password" });
  }

  const errorBox = error && (
    <Alert variant="destructive" data-testid="network-sign-in-error">
      <AlertCircle />
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  );

  if (step.kind === "password") {
    return (
      <form
        method="post"
        className="grid gap-3"
        aria-label="Sign in with your network account"
        onSubmit={(e) => {
          e.preventDefault();
          void submitPassword();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="net-username">Network account</Label>
          <Input
            id="net-username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="jsmith or jsmith@mercerlandmark.com"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="net-password">Password</Label>
          <PasswordInput
            id="net-password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>
        {errorBox}
        <Button type="submit" size="lg" disabled={!hydrated || pending} data-testid="network-sign-in">
          {pending ? "Signing in…" : "Sign in"}
        </Button>
        <p className="text-muted-foreground text-center text-xs">
          The account and password you use to sign in to your PC.
        </p>
      </form>
    );
  }

  const codeField = (
    <div className="grid gap-1.5">
      <Label htmlFor="net-code">6-digit code</Label>
      <Input
        id="net-code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9 ]{6,7}"
        maxLength={7}
        className="text-center font-mono text-lg tracking-widest"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        autoFocus
        required
      />
    </div>
  );

  return (
    <form
      method="post"
      className="grid gap-3"
      aria-label={step.kind === "enroll" ? "Set up your authenticator" : "Enter your code"}
      onSubmit={(e) => {
        e.preventDefault();
        void submitCode();
      }}
    >
      {step.kind === "enroll" ? (
        <div className="grid gap-2 text-sm" data-testid="enroll-authenticator">
          <p className="flex items-center gap-2 font-medium">
            <ShieldCheck className="text-primary size-4" aria-hidden /> Set up your authenticator
          </p>
          <p className="text-muted-foreground">
            IT staff confirm network sign-ins with a code. Scan this with Microsoft Authenticator (or any authenticator
            app), then type the code it shows.
          </p>
          <div
            className="mx-auto rounded-md border bg-white p-2"
            data-testid="authenticator-qr"
            // An SVG made on the server from the otpauth:// address.
            dangerouslySetInnerHTML={{ __html: step.qrSvg }}
          />
          <p className="text-muted-foreground text-xs">
            Can&apos;t scan? Enter this key instead:{" "}
            <code className="text-foreground break-all" data-testid="authenticator-secret">
              {step.secret.match(/.{1,4}/g)?.join(" ")}
            </code>
          </p>
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">Open your authenticator app and type the code for IT Hub.</p>
      )}
      {codeField}
      {errorBox}
      <Button type="submit" size="lg" disabled={!hydrated || pending} data-testid="network-code-submit">
        {pending ? "Checking…" : step.kind === "enroll" ? "Finish setting up" : "Sign in"}
      </Button>
      <button
        type="button"
        className="text-muted-foreground text-xs underline"
        onClick={() => {
          setStep({ kind: "password" });
          setError(undefined);
        }}
      >
        Start again
      </button>
    </form>
  );
}
