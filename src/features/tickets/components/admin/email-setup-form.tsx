"use client";

import { AlertTriangle, Check as CheckIcon, X } from "lucide-react";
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
import { EmailConnection } from "./email-connection";
import { Check, Field, FormError, SectionHeading, useAction } from "./ui";

type CheckRow = { label: string; status: "ok" | "warn" | "fail"; detail?: string };

/**
 * Admin → Email and the wizard's Email step: one form, saved piece by piece. Each save refreshes
 * the page; nothing here remounts for it, so what someone chose but hasn't saved yet (another way
 * in, say, picked while the mailbox was still saving) stays as they left it.
 */
export function EmailSetupForm({ view }: { view: EmailSetupView }) {
  const save = useAction();
  const [mailbox, setMailbox] = useState(view.mailbox);
  const [domains, setDomains] = useState(view.companyDomains.join(", "));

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
          const sent = { mailbox, domains };
          void save.run(
            saveEmailSettingsAction,
            {
              mailbox: mailbox.trim(),
              companyDomains: domains
                .split(/[\s,;]+/)
                .map((d) => d.trim())
                .filter(Boolean),
            },
            (saved) => {
              // Show what was saved (no domains: the mailbox's own), unless it was edited meanwhile.
              if (!saved) return;
              setMailbox((now) => (now === sent.mailbox ? saved.mailbox : now));
              setDomains((now) => (now === sent.domains ? saved.companyDomains.join(", ") : now));
            },
          );
        }}
      >
        <SectionHeading title="The help desk mailbox" />
        <Field
          id="email-mailbox"
          label="Mailbox address"
          hint="The mailbox people email for help (decision 28: the one NinjaOne uses today, or a test mailbox for a pilot). Replies and notifications are sent from this address."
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

      <EmailConnection view={view} />

      <CheckAndTurnOn key={`${view.mailbox}|${view.connection}`} view={view} />
    </div>
  );
}

/**
 * The check and the on/off switch. Their results and the NinjaOne confirmation are about the saved
 * mailbox and way in, so they start over (the key) when either of those changes.
 */
function CheckAndTurnOn({ view }: { view: EmailSetupView }) {
  const toggle = useAction();
  const [stopped, setStopped] = useState(false);
  const [checks, setChecks] = useState<CheckRow[]>();
  const [checking, setChecking] = useState(false);
  const [testResult, setTestResult] = useState<string>();
  const [testError, setTestError] = useState<string>();

  const fails = checks?.some((c) => c.status === "fail");

  return (
    <>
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
                disabled={
                  toggle.pending ||
                  !stopped ||
                  !view.mailbox ||
                  (view.connection !== "imap" && !view.microsoftReady) ||
                  (view.connection === "signin" && !view.signin)
                }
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
    </>
  );
}
