"use client";

import { CheckCircle2, CircleSlash, Loader2, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CopyValue } from "@/components/copy-value";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { labelRoles } from "@/lib/roles";
import type { CheckItem, EntraSetupView } from "../entra-setup";
import { checkEntraSetupAction, microsoftSignInSinceAction, saveEntraSettingsAction } from "../setup-actions";
import { EntraAutoSetup } from "./entra-auto-setup";

const ON_SERVER = "Set on the server by the installer (.env or a secret file). Change it there.";

/** How to register the app in Entra, with the exact values to paste. */
function RegistrationSteps({ view }: { view: EntraSetupView }) {
  return (
    <ol className="grid list-decimal gap-2 pl-5 text-sm">
      <li>
        Entra admin center → App registrations → <strong>New registration</strong>. Single tenant. Redirect URI
        (platform Web):{" "}
        {view.redirectUri ? (
          <CopyValue value={view.redirectUri} label="redirect-uri" />
        ) : (
          "set the site's address first"
        )}
        {view.officeRedirectUri && (
          <>
            {" "}
            and the office address&apos;s, used until the first visit through the tunnel:{" "}
            <CopyValue value={view.officeRedirectUri} label="office-redirect-uri" />
          </>
        )}
      </li>
      <li>
        <strong>Certificates &amp; secrets</strong> → New client secret (24 months). Copy its <em>Value</em>.
      </li>
      <li>
        <strong>App roles</strong> → create one per role, allowed for Users/Groups, with these exact values:{" "}
        {view.appRoles.map((r) => (
          <span key={r} className="mr-1">
            <CopyValue value={r} />
          </span>
        ))}
        . Anyone without a role signs in as a Requester.
      </li>
      <li>
        <strong>Token configuration</strong> → add the optional ID-token claims <code>acct</code> (required: it keeps
        guests out) and <code>email</code>.
      </li>
      <li>
        <strong>API permissions</strong> → Microsoft Graph, Application: <code>User.Read.All</code> and{" "}
        <code>GroupMember.Read.All</code>, then <strong>Grant admin consent</strong>. (Signing in to the help desk
        mailbox needs a few delegated permissions too: see Admin → Email.)
      </li>
      <li>
        Enterprise applications → the app → <strong>Users and groups</strong>: assign your security groups their roles
        (IT Admins → Admin, and so on).
      </li>
    </ol>
  );
}

function CheckList({ items }: { items: CheckItem[] }) {
  return (
    <ul className="grid gap-2 text-sm" data-testid="entra-checks">
      {items.map((i) => (
        <li key={i.name} className="flex gap-2" data-status={i.status}>
          {i.status === "ok" ? (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green-600" aria-label="OK" />
          ) : i.status === "skipped" ? (
            <CircleSlash className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-label="Skipped" />
          ) : (
            <XCircle className="text-destructive mt-0.5 size-4 shrink-0" aria-label="Failed" />
          )}
          <span>
            <span className="font-medium">{i.name}</span>
            {i.detail && <span className="text-muted-foreground block">{i.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

type SignIn = { name: string; email: string | null; roles: string[]; at?: string } | null;

/** Waits for someone to sign in with Microsoft in another window, then says who and with which roles. */
function SignInTest({ signInUrl }: { signInUrl: string }) {
  const [since, setSince] = useState<string>();
  const [result, setResult] = useState<SignIn>(null);

  useEffect(() => {
    if (!since || result) return;
    const timer = setInterval(async () => {
      const res = await microsoftSignInSinceAction({ since });
      if (res.ok && res.data) setResult(res.data);
    }, 3000);
    return () => clearInterval(timer);
  }, [since, result]);

  return (
    <div className="grid gap-2 rounded-md border p-3 text-sm" data-testid="sign-in-test">
      <p className="font-medium">Test a Microsoft sign-in</p>
      {!since && (
        <>
          <p className="text-muted-foreground">
            Open the sign-in page in a private (InPrivate or incognito) window, so this session stays signed in, and
            sign in with Microsoft as someone who should be an Admin.
          </p>
          <div>
            <Button type="button" variant="outline" onClick={() => setSince(new Date().toISOString())}>
              Start the test
            </Button>
          </div>
        </>
      )}
      {since && !result && (
        <p className="text-muted-foreground flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" /> Waiting for a Microsoft sign-in at{" "}
          <CopyValue value={signInUrl} label="sign-in-url" />
        </p>
      )}
      {result && (
        <Alert data-testid="sign-in-test-result">
          <AlertDescription>
            <span>
              <strong>{result.name}</strong> signed in with Microsoft as {labelRoles(result.roles).join(", ")}.
              {!result.roles.includes("ADMIN") &&
                " They don't have the Admin app role: check the group assignment under Enterprise applications → Users and groups, then sign in again."}
            </span>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

export function MicrosoftSignInForm({ view }: { view: EntraSetupView }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checks, setChecks] = useState<CheckItem[]>();

  async function runCheck() {
    setChecking(true);
    const res = await checkEntraSetupAction({});
    setChecking(false);
    if (res.ok) setChecks(res.data);
    else setError(res.error);
  }

  async function save(form: FormData) {
    setPending(true);
    setError(undefined);
    setChecks(undefined);
    const res = await saveEntraSettingsAction({
      tenantId: String(form.get("tenantId") ?? view.tenantId).trim(),
      clientId: String(form.get("clientId") ?? view.clientId).trim(),
      clientSecret: String(form.get("clientSecret") ?? ""),
    });
    setPending(false);
    if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
    router.refresh();
    if (res.data.ready) await runCheck();
  }

  const allOnServer = Object.values(view.source).every((s) => s === "server");

  const field = (key: "tenantId" | "clientId", label: string) => (
    <div className="grid gap-1.5">
      <Label htmlFor={key}>{label}</Label>
      <Input
        id={key}
        name={key}
        defaultValue={view[key]}
        placeholder="00000000-0000-0000-0000-000000000000"
        disabled={view.source[key] === "server"}
        autoComplete="off"
      />
      {view.source[key] === "server" && <p className="text-muted-foreground text-xs">{ON_SERVER}</p>}
    </div>
  );

  return (
    <div className="grid gap-6">
      {!view.addressOk && (
        <Alert data-testid="needs-https">
          <AlertDescription>
            <span>
              Microsoft only accepts an <strong>https://</strong> redirect address, so set up the site&apos;s address
              and HTTPS first (the previous step, or Admin → Address and HTTPS), or remote access (Admin → Remote
              access), which is always HTTPS. You can still enter the details now.
            </span>
          </AlertDescription>
        </Alert>
      )}
      <EntraAutoSetup view={view} />

      <details className="rounded-md border p-3">
        <summary className="cursor-pointer text-sm font-medium">
          Or do it by hand: register the app in Microsoft Entra ID
        </summary>
        <div className="mt-3">
          <RegistrationSteps view={view} />
        </div>
      </details>

      <form
        key={`${view.tenantId}|${view.clientId}|${view.hasSecret}`}
        method="post"
        onSubmit={(e) => {
          e.preventDefault();
          void save(new FormData(e.currentTarget));
        }}
        className="grid max-w-xl gap-4"
        aria-label="Microsoft sign-in"
      >
        {field("tenantId", "Directory (tenant) ID")}
        {field("clientId", "Application (client) ID")}
        <div className="grid gap-1.5">
          <Label htmlFor="clientSecret">Client secret</Label>
          <Input
            id="clientSecret"
            name="clientSecret"
            type="password"
            autoComplete="off"
            disabled={view.source.clientSecret === "server"}
            placeholder={
              view.source.clientSecret === "server"
                ? "Set on the server"
                : view.hasSecret
                  ? "Stored. Leave empty to keep it"
                  : "Paste the secret's Value"
            }
          />
          <p className="text-muted-foreground text-xs">
            {view.source.clientSecret === "server"
              ? ON_SERVER
              : view.secretExpiresAt
                ? `Created by the automatic setup; valid until ${view.secretExpiresAt.slice(0, 10)}. Run the setup again before then to replace it.`
                : "Stored encrypted. It's never shown again, and you can replace it here when it expires."}
          </p>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          {/* When the installer set all three, there's nothing to save here: only the check. */}
          {!allOnServer && (
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save and check"}
            </Button>
          )}
          {view.ready && (
            <Button type="button" variant={allOnServer ? "default" : "outline"} disabled={checking} onClick={runCheck}>
              {checking ? "Checking…" : allOnServer ? "Check" : "Check again"}
            </Button>
          )}
        </div>
      </form>

      {checking && !checks && (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" /> Checking with Microsoft…
        </p>
      )}
      {checks && <CheckList items={checks} />}
      {view.ready && <SignInTest signInUrl={view.signInUrl} />}
    </div>
  );
}
