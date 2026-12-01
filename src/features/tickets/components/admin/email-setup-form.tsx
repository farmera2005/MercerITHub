"use client";

import { AlertTriangle, Check as CheckIcon, Copy, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  checkMailboxAction,
  saveEmailSettingsAction,
  sendTestEmailAction,
  setEmailEnabledAction,
} from "../../email-actions";
import type { EmailSetupView } from "../../email/setup";
import { Check, Field, FormError, SectionHeading, useAction } from "./ui";

type CheckRow = { label: string; status: "ok" | "warn" | "fail"; detail?: string };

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

function CopyBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative">
      <pre className="bg-muted overflow-x-auto rounded-md border p-3 text-xs" data-testid="exchange-commands">
        {text}
      </pre>
      <button
        type="button"
        className="bg-background text-muted-foreground hover:text-foreground absolute top-2 right-2 rounded border p-1"
        aria-label="Copy the commands"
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

/** Admin → Email and the wizard's Email step: one form, saved piece by piece. */
export function EmailSetupForm({ view }: { view: EmailSetupView }) {
  const save = useAction();
  const toggle = useAction();
  const [mailbox, setMailbox] = useState(view.mailbox);
  const [domains, setDomains] = useState(view.companyDomains.join(", "));
  const [stopped, setStopped] = useState(false);
  const [checks, setChecks] = useState<CheckRow[]>();
  const [checking, setChecking] = useState(false);
  const [testResult, setTestResult] = useState<string>();
  const [testError, setTestError] = useState<string>();

  const fails = checks?.some((c) => c.status === "fail");

  return (
    <div className="grid max-w-3xl gap-10">
      <section className="grid gap-2" aria-label="Status" data-testid="email-status">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              "rounded px-2 py-0.5 text-xs font-medium",
              view.enabled ? "bg-primary text-primary-foreground" : "bg-muted",
            )}
          >
            Email is {view.enabled ? "on" : "off"}
          </span>
          {view.enabled && view.intake?.lastPollAt && (
            <span className="text-muted-foreground text-sm">Last read {formatDateTime(view.intake.lastPollAt)}</span>
          )}
        </div>
        {view.enabled && view.intake?.lastError && (
          <p className="text-danger text-sm">
            Reading the mailbox failed{view.intake.lastErrorAt && <> at {formatDateTime(view.intake.lastErrorAt)}</>}:{" "}
            {view.intake.lastError}
          </p>
        )}
        <p className="text-muted-foreground text-sm">
          Last 24 hours: {view.counts.inLastDay} received, {view.counts.outLastDay} sent
          {view.counts.queued > 0 && <>, {view.counts.queued} waiting to send</>}
          {view.counts.failed > 0 && <>, {view.counts.failed} couldn&apos;t be sent</>}. {view.counts.review} in{" "}
          <Link href="/tickets/email-review" className="underline">
            email review
          </Link>
          .
        </p>
        {view.lastSendError && <p className="text-danger text-xs">Last send error: {view.lastSendError}</p>}
      </section>

      <form
        method="post"
        className="grid gap-4"
        aria-label="Mailbox"
        onSubmit={(e) => {
          e.preventDefault();
          void save.run(saveEmailSettingsAction, {
            mailbox: mailbox.trim(),
            companyDomains: domains
              .split(/[\s,;]+/)
              .map((d) => d.trim())
              .filter(Boolean),
          });
        }}
      >
        <SectionHeading title="The help desk mailbox" />
        <Field
          id="email-mailbox"
          label="Mailbox address"
          hint="The shared mailbox people email for help (decision 28: the one NinjaOne uses today, or a test mailbox for a pilot)."
        >
          <Input
            id="email-mailbox"
            type="email"
            value={mailbox}
            onChange={(e) => setMailbox(e.target.value)}
            placeholder="helpdesk@mercerlandmark.com"
          />
        </Field>
        <Field
          id="email-domains"
          label="Company email domains"
          hint="Senders in these domains who aren't in IT Hub yet are found in the directory and added. Empty: the mailbox's own domain."
        >
          <Textarea id="email-domains" rows={2} value={domains} onChange={(e) => setDomains(e.target.value)} />
        </Field>
        <FormError error={save.error} />
        <div>
          <Button type="submit" disabled={save.pending} data-testid="save-email">
            {save.pending ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>

      <section className="grid gap-3" aria-label="Exchange">
        <SectionHeading title="Let IT Hub use the mailbox" />
        {!view.microsoftReady || !view.clientId ? (
          <p className="text-warning text-sm">Set up Microsoft sign-in first: email uses the same app registration.</p>
        ) : !view.mailbox ? (
          <p className="text-muted-foreground text-sm">Save the mailbox address first.</p>
        ) : (
          <>
            <p className="text-sm">
              An Exchange administrator runs these in PowerShell (the ExchangeOnlineManagement module). They let IT Hub
              read, file and send mail as <strong>{view.mailbox}</strong> and no other mailbox.
            </p>
            <CopyBlock text={exchangeCommands(view.clientId, view.mailbox)} />
            <p className="text-muted-foreground text-xs">
              Don&apos;t add Mail.Read, Mail.ReadWrite or Mail.Send as API permissions on the app in Entra: that would
              let IT Hub read every mailbox. The roles above are all it needs. A new assignment can take up to 2 hours
              to apply.
            </p>
          </>
        )}
      </section>

      <section className="grid gap-3" aria-label="Check">
        <SectionHeading title="Check it" />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={checking || !view.mailbox}
            data-testid="check-mailbox"
            onClick={async () => {
              setChecking(true);
              const res = await checkMailboxAction({});
              setChecking(false);
              setChecks(res.ok ? res.data : [{ label: "The check ran", status: "fail", detail: res.error }]);
            }}
          >
            {checking ? "Checking…" : "Check the mailbox"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={!view.mailbox}
            onClick={async () => {
              setTestResult(undefined);
              setTestError(undefined);
              const res = await sendTestEmailAction({});
              if (res.ok) setTestResult(`Sent to ${res.data.to}.`);
              else setTestError(res.error);
            }}
          >
            Send me a test email
          </Button>
        </div>
        {checks && (
          <ul className="grid gap-1.5 text-sm" data-testid="mailbox-checks">
            {checks.map((c) => (
              <li key={c.label} className="flex items-start gap-2" data-status={c.status}>
                {c.status === "ok" ? (
                  <CheckIcon className="text-primary mt-0.5 size-4 shrink-0" aria-hidden />
                ) : c.status === "warn" ? (
                  <AlertTriangle className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />
                ) : (
                  <X className="text-danger mt-0.5 size-4 shrink-0" aria-hidden />
                )}
                <span>
                  {c.label}
                  {c.detail && <span className="text-muted-foreground block text-xs">{c.detail}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
        {testResult && <p className="text-primary text-sm">{testResult}</p>}
        <FormError error={testError} />
      </section>

      <section className="grid gap-3" aria-label="Turn email on">
        <SectionHeading title={view.enabled ? "Email is on" : "Turn email on"} />
        {view.enabled ? (
          <>
            <p className="text-sm">
              IT Hub reads {view.mailbox} every {view.pollSeconds} seconds, files what it took into the &ldquo;IT
              Hub&rdquo; folder, and sends replies and notifications from it.
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                disabled={toggle.pending}
                onClick={() => toggle.run(setEmailEnabledAction, { enabled: false })}
              >
                Turn email off
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm">
              Once on, IT Hub reads only mail that arrives from then on (no backlog), and sends replies and
              notifications from the mailbox. To switch over: stop NinjaOne reading the mailbox (or forwarding from it),
              then turn this on.
            </p>
            <Check
              id="email-ninja-stopped"
              label="NinjaOne no longer reads this mailbox (or this is a separate test mailbox)"
              hint="Two systems reading one mailbox would make every email two tickets."
              checked={stopped}
              onChange={setStopped}
            />
            {fails && <p className="text-warning text-sm">The check found problems; fix them first.</p>}
            <div>
              <Button
                type="button"
                disabled={toggle.pending || !stopped || !view.mailbox || !view.microsoftReady}
                data-testid="email-on"
                onClick={() => toggle.run(setEmailEnabledAction, { enabled: true, ninjaOneStopped: stopped })}
              >
                Turn email on
              </Button>
            </div>
          </>
        )}
        <FormError error={toggle.error} />
      </section>
    </div>
  );
}
