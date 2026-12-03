"use client";

import { Check as CheckIcon, Copy } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { saveEmailConnectionAction, signOutMailboxAction } from "../../email-actions";
import type { EmailSetupView } from "../../email/setup";
import { Field, FormError, SectionHeading, Select, useAction } from "./ui";

type Connection = EmailSetupView["connection"];
type Server = EmailSetupView["imap"];

/** The PowerShell an Exchange admin runs: IT Hub may read and send as this one mailbox only. */
function exchangeCommands(clientId: string, mailbox: string) {
  return [
    "Connect-ExchangeOnline",
    "",
    "# 1. Tell Exchange about IT Hub's app (Object ID: Entra admin center → Enterprise applications → IT Hub)",
    `New-ServicePrincipal -AppId ${clientId} -ObjectId <enterprise-application-object-id> -DisplayName "IT Hub"`,
    "",
    "# 2. A scope that holds only the help desk mailbox",
    `New-ManagementScope -Name "IT Hub mailbox" -RecipientRestrictionFilter "PrimarySmtpAddress -eq '${mailbox}'"`,
    "",
    "# 3. Read, file and send mail, in that scope only",
    `New-ManagementRoleAssignment -App ${clientId} -Role "Application Mail.ReadWrite" -CustomResourceScope "IT Hub mailbox"`,
    `New-ManagementRoleAssignment -App ${clientId} -Role "Application Mail.Send" -CustomResourceScope "IT Hub mailbox"`,
    "",
    "# 4. Should show InScope: True for both roles",
    `Test-ServicePrincipalAuthorization -Identity ${clientId} -Resource ${mailbox}`,
  ].join("\n");
}

export function CopyBlock({ text, testid }: { text: string; testid?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative">
      <pre className="bg-muted overflow-x-auto rounded-md border p-3 pr-10 text-xs" data-testid={testid}>
        {text}
      </pre>
      <button
        type="button"
        className="bg-background text-muted-foreground hover:text-foreground absolute top-2 right-2 rounded border p-1"
        aria-label="Copy"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            // Clipboard blocked: the text stays selectable.
          }
        }}
      >
        {copied ? <CheckIcon className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}

const CHOICES: Array<{ id: Connection; title: string; detail: string }> = [
  {
    id: "signin",
    title: "Sign in to the mailbox (Microsoft 365)",
    detail:
      "An Admin signs in on Microsoft's page as the help desk account, or as someone with Full Access to it. No Exchange PowerShell.",
  },
  {
    id: "imap",
    title: "Another mail server (IMAP and SMTP)",
    detail:
      "A server name, username and password. For mailboxes outside Microsoft 365: Microsoft 365 doesn't allow reading mail with just a password.",
  },
  {
    id: "app",
    title: "App access scoped by Exchange (advanced)",
    detail:
      "The app registration reads and sends as the mailbox by itself, limited to it with Exchange PowerShell. Nothing to renew when passwords change.",
  },
];

function ServerFields({
  prefix,
  label,
  value,
  onChange,
  usernameHint,
}: {
  prefix: string;
  label: string;
  value: Server;
  onChange: (v: Server) => void;
  usernameHint?: string;
}) {
  return (
    <fieldset className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_6rem_10rem]">
      <legend className="mb-1 text-sm font-medium">{label}</legend>
      <Field id={`${prefix}-host`} label="Server">
        <Input
          id={`${prefix}-host`}
          value={value.host}
          onChange={(e) => onChange({ ...value, host: e.target.value })}
          placeholder={prefix === "imap" ? "imap.example.com" : "smtp.example.com"}
        />
      </Field>
      <Field id={`${prefix}-port`} label="Port">
        <Input
          id={`${prefix}-port`}
          type="number"
          value={value.port}
          onChange={(e) => onChange({ ...value, port: Number(e.target.value) })}
        />
      </Field>
      <Field id={`${prefix}-security`} label="Security">
        <Select
          id={`${prefix}-security`}
          value={value.security}
          onChange={(e) => {
            const security = e.target.value as Server["security"];
            const port =
              prefix === "imap"
                ? security === "tls"
                  ? 993
                  : 143
                : security === "tls"
                  ? 465
                  : security === "starttls"
                    ? 587
                    : 25;
            onChange({ ...value, security, port });
          }}
        >
          <option value="tls">TLS</option>
          <option value="starttls">STARTTLS</option>
          <option value="none">None (test servers only)</option>
        </Select>
      </Field>
      <Field id={`${prefix}-username`} label="Username" hint={usernameHint} className="sm:col-span-3">
        <Input
          id={`${prefix}-username`}
          value={value.username}
          autoComplete="off"
          onChange={(e) => onChange({ ...value, username: e.target.value })}
        />
      </Field>
    </fieldset>
  );
}

/**
 * How IT Hub gets into the help desk mailbox (decision 42): signing in to it, IMAP/SMTP with a
 * password, or the app registration scoped by Exchange.
 */
export function EmailConnection({ view }: { view: EmailSetupView }) {
  const save = useAction();
  const signOut = useAction();
  const path = usePathname();
  const params = useSearchParams();
  const [choice, setChoice] = useState<Connection>(view.connection);
  const [imap, setImap] = useState<Server>(view.imap);
  const [smtp, setSmtp] = useState<Server>(view.smtp);
  const [password, setPassword] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const signedIn = params.get("signedIn");
  const signinError = params.get("signinError");
  const microsoft = choice !== "imap";

  const saveChoice = (connection: Connection) =>
    save.run(
      saveEmailConnectionAction,
      connection === "imap"
        ? { connection, imap, smtp, password: password || undefined, smtpPassword: smtpPassword || undefined }
        : { connection },
      () => {
        setPassword("");
        setSmtpPassword("");
      },
    );

  return (
    <section className="grid gap-4" aria-label="Mailbox access" data-testid="email-connection">
      <SectionHeading title="How IT Hub gets into the mailbox" />
      <div className="grid gap-2" role="radiogroup" aria-label="How IT Hub gets into the mailbox">
        {CHOICES.map((c) => (
          <label
            key={c.id}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm",
              choice === c.id && "border-primary bg-primary/5",
            )}
          >
            <input
              type="radio"
              name="email-connection"
              className="accent-primary mt-1"
              checked={choice === c.id}
              onChange={() => setChoice(c.id)}
              data-testid={`connection-${c.id}`}
            />
            <span>
              <span className="font-medium">
                {c.title}
                {c.id === "signin" && <span className="text-muted-foreground font-normal"> (recommended)</span>}
                {view.connection === c.id && <span className="text-primary font-normal"> · in use</span>}
              </span>
              <span className="text-muted-foreground block text-xs">{c.detail}</span>
            </span>
          </label>
        ))}
      </div>

      {microsoft && (!view.microsoftReady || !view.clientId) && (
        <p className="text-warning text-sm">Set up Microsoft sign-in first: this uses the same app registration.</p>
      )}
      {!view.mailbox && <p className="text-muted-foreground text-sm">Save the mailbox address first.</p>}

      {choice === "signin" && view.microsoftReady && view.mailbox && (
        <div className="grid gap-3">
          {view.signin ? (
            <p className="text-sm" data-testid="mailbox-signed-in">
              Signed in as <strong>{view.signin.account}</strong> since {formatDateTime(view.signin.connectedAt)}.
              {view.connection !== "signin" && " Choose Use this to switch to it."}
            </p>
          ) : (
            <p className="text-sm">
              Sign in as <strong>{view.mailbox}</strong>. If it&apos;s a shared mailbox (it has no password of its own),
              sign in as someone who has Full Access and Send As on it.
            </p>
          )}
          {signedIn && signedIn !== view.signin?.account && (
            <p className="text-primary text-sm" role="status">
              Signed in as {signedIn}.
            </p>
          )}
          <FormError error={signinError ?? undefined} />
          <div className="flex flex-wrap gap-2">
            <Button asChild data-testid="mailbox-signin">
              <a href={`${view.signinElsewhere ?? ""}/api/email/connect?returnTo=${encodeURIComponent(path)}`}>
                {view.signin ? "Sign in again" : "Sign in to the mailbox"}
              </a>
            </Button>
            {view.signin && view.connection !== "signin" && (
              <Button type="button" variant="outline" disabled={save.pending} onClick={() => void saveChoice("signin")}>
                Use this
              </Button>
            )}
            {view.signin && (
              <Button
                type="button"
                variant="ghost"
                disabled={signOut.pending}
                onClick={() => void signOut.run(signOutMailboxAction, {})}
              >
                Sign out
              </Button>
            )}
          </div>
          {view.signinElsewhere && (
            <p className="text-muted-foreground text-xs" data-testid="mailbox-signin-elsewhere">
              You&apos;ll continue at {new URL(view.signinElsewhere).host}, the address Microsoft sends the sign-in back
              to (sign in to IT Hub there if it asks).
            </p>
          )}
          <details className="text-sm" open={!view.signin}>
            <summary className="cursor-pointer font-medium">Once, in Entra: let the app sign in to mail</summary>
            <ol className="mt-2 grid list-decimal gap-2 pl-5">
              <li>
                Entra admin center → App registrations → IT Hub → <strong>Authentication</strong> → Web → Add URI:
                <CopyBlock text={view.signinRedirectUri || "(set the address in Admin → Address and HTTPS first)"} />
              </li>
              <li>
                <strong>API permissions</strong> → Add a permission → Microsoft Graph → <strong>Delegated</strong>:{" "}
                {view.signinScopes.join(", ")}. Then <strong>Grant admin consent</strong>.
              </li>
            </ol>
            <p className="text-muted-foreground mt-2 text-xs">
              Delegated permissions only reach mailboxes the signed-in account can open itself. If that account&apos;s
              password changes, or Microsoft asks it to sign in again, IT Hub tells Admins and someone clicks Sign in
              again.
            </p>
          </details>
        </div>
      )}

      {choice === "imap" && (
        <form
          className="grid gap-4"
          aria-label="Mail server"
          onSubmit={(e) => {
            e.preventDefault();
            void saveChoice("imap");
          }}
        >
          <ServerFields
            prefix="imap"
            label="Reading mail (IMAP)"
            value={imap}
            onChange={setImap}
            usernameHint="Usually the mailbox address."
          />
          <Field
            id="imap-password"
            label="Password"
            hint={
              view.passwordFromServer
                ? "Set on the server (a Docker secret); it wins over one typed here."
                : view.passwordSet
                  ? "Saved. Leave empty to keep it."
                  : "Stored encrypted. Use an app password if the provider offers them."
            }
          >
            <Input
              id="imap-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          <ServerFields
            prefix="smtp"
            label="Sending mail (SMTP)"
            value={smtp}
            onChange={setSmtp}
            usernameHint="Leave empty to use the IMAP username and password."
          />
          {smtp.username && (
            <Field
              id="smtp-password"
              label="SMTP password"
              hint={view.smtpPasswordSet ? "Saved. Leave empty to keep it." : undefined}
            >
              <Input
                id="smtp-password"
                type="password"
                autoComplete="new-password"
                value={smtpPassword}
                onChange={(e) => setSmtpPassword(e.target.value)}
              />
            </Field>
          )}
          <FormError error={save.error} />
          <div>
            <Button type="submit" disabled={save.pending} data-testid="save-mail-server">
              {save.pending ? "Saving…" : view.connection === "imap" ? "Save" : "Save and use this"}
            </Button>
          </div>
        </form>
      )}

      {choice === "app" && view.microsoftReady && view.clientId && view.mailbox && (
        <div className="grid gap-3">
          <p className="text-sm">
            An Exchange administrator runs these in PowerShell (the ExchangeOnlineManagement module). They let IT Hub
            read, file and send mail as <strong>{view.mailbox}</strong> and no other mailbox.
          </p>
          <CopyBlock text={exchangeCommands(view.clientId, view.mailbox)} testid="exchange-commands" />
          <p className="text-muted-foreground text-xs">
            Don&apos;t add Mail.Read, Mail.ReadWrite or Mail.Send as application permissions on the app in Entra: that
            would let IT Hub read every mailbox. The roles above are all it needs. A new assignment can take up to 2
            hours to apply.
          </p>
          {view.connection !== "app" && (
            <div>
              <Button type="button" variant="outline" disabled={save.pending} onClick={() => void saveChoice("app")}>
                Use this
              </Button>
            </div>
          )}
        </div>
      )}
      {choice !== "imap" && <FormError error={save.error ?? signOut.error} />}
    </section>
  );
}
