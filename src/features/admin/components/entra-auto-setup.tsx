"use client";

import { CheckCircle2, CircleSlash, ExternalLink, Loader2, Wand2, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { CopyValue } from "@/components/copy-value";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { AutoSetupStart, AutoSetupStep } from "../entra-autosetup";
import type { CheckItem, EntraSetupView } from "../entra-setup";
import {
  applyEntraAutoSetupAction,
  assignEntraRolesAction,
  checkEntraSetupAction,
  endEntraAutoSetupAction,
  listEntraGroupsAction,
  pollEntraAutoSetupAction,
  startEntraAutoSetupAction,
} from "../setup-actions";

type Phase =
  | { at: "idle" }
  | { at: "code"; start: AutoSetupStart }
  | { at: "working"; account: string }
  | { at: "done"; account: string; steps: AutoSetupStep[]; ok: boolean };

const ROLES: Array<{ value: string; label: string; hint: string }> = [
  { value: "Admin", label: "Admin", hint: "for example IT Admins" },
  { value: "Agent", label: "Agent", hint: "for example IT Staff" },
  { value: "KnowledgeManager", label: "Knowledge Manager", hint: "for example IT Knowledge Managers" },
  { value: "Approver", label: "Approver", hint: "for example Change Approvers" },
];

function StepIcon({ status }: { status: "ok" | "failed" | "skipped" }) {
  if (status === "ok") return <CheckCircle2 className="text-primary mt-0.5 size-4 shrink-0" aria-hidden />;
  if (status === "skipped") return <CircleSlash className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />;
  return <XCircle className="text-danger mt-0.5 size-4 shrink-0" aria-hidden />;
}

/** Which groups get each role (optional; only without AD sign-in, where roles come from Entra). */
function RoleGroups({ onDone }: { onDone: () => void }) {
  const [groups, setGroups] = useState<Array<{ id: string; displayName: string }>>();
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<number>();

  useEffect(() => {
    void listEntraGroupsAction({ search: "" }).then((r) => (r.ok ? setGroups(r.data) : setError(r.error)));
  }, []);

  if (error) return <p className="text-danger text-sm">{error}</p>;
  if (!groups)
    return (
      <p className="text-muted-foreground flex items-center gap-2 text-sm">
        <Loader2 className="size-4 animate-spin" aria-hidden /> Loading your groups…
      </p>
    );
  return (
    <div className="grid gap-3" data-testid="entra-role-groups">
      <p className="text-sm">
        <span className="font-medium">Who gets each role?</span> Pick the security groups. Everyone else signs in as a
        Requester. You can skip this and do it later in Entra.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {ROLES.map((r) => (
          <label key={r.value} className="grid gap-1 text-sm">
            <span className="font-medium">{r.label}</span>
            <select
              multiple
              aria-label={`Groups for ${r.label}`}
              className="border-input bg-background h-24 rounded-md border px-2 py-1 text-sm"
              value={chosen[r.value] ?? []}
              onChange={(e) => setChosen({ ...chosen, [r.value]: [...e.target.selectedOptions].map((o) => o.value) })}
            >
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.displayName}
                </option>
              ))}
            </select>
            <span className="text-muted-foreground text-xs">{r.hint}; Ctrl-click for more than one</span>
          </label>
        ))}
      </div>
      {saved !== undefined && <p className="text-primary text-sm">Done: {saved} assignment(s) added.</p>}
      <div className="flex gap-2">
        <Button
          type="button"
          disabled={saving || Object.values(chosen).every((v) => !v.length)}
          onClick={async () => {
            setSaving(true);
            const r = await assignEntraRolesAction({ roles: chosen });
            setSaving(false);
            if (!r.ok) return setError(r.error);
            setSaved(r.data.added);
          }}
        >
          {saving ? "Saving…" : "Give these groups their roles"}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          {saved !== undefined ? "Finish" : "Skip"}
        </Button>
      </div>
    </div>
  );
}

/**
 * "Set it up for me" (decision 43): one sign-in with a Microsoft admin account, and IT Hub does
 * the app registration steps itself.
 */
export function EntraAutoSetup({ view }: { view: EntraSetupView }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const [error, setError] = useState<string>();
  const [checks, setChecks] = useState<CheckItem[]>();
  const [checking, setChecking] = useState(false);
  const [rolesOpen, setRolesOpen] = useState(false);
  const stopped = useRef(false);

  /** A new secret and consent take Microsoft a little while to apply: check a few times. */
  async function checkUntilReady() {
    setChecking(true);
    for (let i = 0; i < 12; i++) {
      const r = await checkEntraSetupAction({});
      if (r.ok) {
        setChecks(r.data);
        if (r.data.every((c) => c.status !== "failed")) break;
      }
      await new Promise((res) => setTimeout(res, 10_000));
    }
    setChecking(false);
  }

  // While the code is showing, ask Microsoft every few seconds whether the admin has signed in.
  useEffect(() => {
    if (phase.at !== "code") return;
    stopped.current = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const r = await pollEntraAutoSetupAction({});
      if (stopped.current) return;
      if (!r.ok) {
        setError(r.error);
        return setPhase({ at: "idle" });
      }
      if (r.data.state === "waiting") {
        timer = setTimeout(tick, Math.max(2, phase.start.interval) * 1000);
        return;
      }
      if (r.data.state === "failed") {
        setError(r.data.message);
        return setPhase({ at: "idle" });
      }
      const account = r.data.account;
      setPhase({ at: "working", account });
      const done = await applyEntraAutoSetupAction({});
      if (!done.ok) {
        setError(done.error);
        return setPhase({ at: "idle" });
      }
      const ok = done.data.steps.every((s) => s.status !== "failed");
      setPhase({ at: "done", account, steps: done.data.steps, ok });
      router.refresh();
      if (ok) {
        if (!view.adEnabled) setRolesOpen(true);
        void checkUntilReady();
      }
    };
    timer = setTimeout(tick, 1000);
    return () => {
      stopped.current = true;
      clearTimeout(timer);
    };
    // Runs once per code shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase.at === "code" ? phase.start.userCode : null]);

  async function start() {
    setError(undefined);
    setChecks(undefined);
    const r = await startEntraAutoSetupAction({});
    if (!r.ok) return setError(r.error);
    setPhase({ at: "code", start: r.data });
  }

  async function cancel() {
    stopped.current = true;
    await endEntraAutoSetupAction({});
    setPhase({ at: "idle" });
  }

  return (
    <section className="grid gap-3 rounded-md border p-4" aria-label="Set it up for me" data-testid="entra-auto-setup">
      <div className="flex items-start gap-3">
        <Wand2 className="text-primary mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="grid gap-1">
          <h2 className="font-medium">
            Set it up for me <span className="text-muted-foreground font-normal">(recommended)</span>
          </h2>
          <p className="text-muted-foreground text-sm">
            Sign in once with a Microsoft account that can register apps and grant admin consent (a Global
            Administrator, or an Application Administrator who is also a Privileged Role Administrator). IT Hub
            registers the app, sets its roles and permissions, grants consent and creates the client secret, then fills
            in everything below.
            {view.ready && " Run it again any time: it updates the same app and replaces the secret it made."}
          </p>
        </div>
      </div>

      {!view.addressOk && (
        <p className="text-warning text-sm">
          Set up the site&apos;s address and HTTPS, or remote access, first: Microsoft needs an https:// address.
        </p>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription data-testid="entra-auto-error">{error}</AlertDescription>
        </Alert>
      )}

      {phase.at === "idle" && (
        <div>
          <Button type="button" disabled={!view.addressOk} onClick={() => void start()} data-testid="entra-auto-start">
            {view.ready ? "Run the setup again" : "Set it up for me"}
          </Button>
        </div>
      )}

      {phase.at === "code" && (
        <div className="bg-muted/50 grid gap-3 rounded-md p-3 text-sm" data-testid="entra-auto-code">
          <ol className="grid list-decimal gap-2 pl-5">
            <li>
              Open{" "}
              <a
                href={phase.start.verificationUri}
                target="_blank"
                rel="noreferrer"
                className="text-primary inline-flex items-center gap-1 font-medium underline"
              >
                {phase.start.verificationUri.replace(/^https:\/\//, "")}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
              .
            </li>
            <li>
              Enter this code: <CopyValue value={phase.start.userCode} label="device-code" />
            </li>
            <li>
              Sign in with the admin account and accept the permissions for{" "}
              <strong>Microsoft Graph Command Line Tools</strong> (Microsoft&apos;s own app for admin scripts, used only
              for this setup).
            </li>
          </ol>
          <p className="text-muted-foreground flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Waiting for you to sign in. This page carries on by
            itself.
          </p>
          <div>
            <Button type="button" variant="ghost" size="sm" onClick={() => void cancel()}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {phase.at === "working" && (
        <p className="flex items-center gap-2 text-sm" data-testid="entra-auto-working">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Signed in as {phase.account}. Setting up the app in
          Microsoft Entra ID…
        </p>
      )}

      {phase.at === "done" && (
        <div className="grid gap-3">
          <ul className="grid gap-1.5 text-sm" data-testid="entra-auto-steps">
            {phase.steps.map((s) => (
              <li key={s.name} className="flex items-start gap-2" data-status={s.status}>
                <StepIcon status={s.status} />
                <span>
                  {s.name}
                  {s.detail && <span className="text-muted-foreground block text-xs">{s.detail}</span>}
                </span>
              </li>
            ))}
          </ul>
          {phase.ok && (
            <div className="grid gap-1.5 text-sm" data-testid="entra-auto-checks">
              {checking && (
                <p className="text-muted-foreground flex items-center gap-2">
                  <Loader2 className="size-4 animate-spin" aria-hidden /> Checking it works. Microsoft can take a minute
                  or two to apply a new app.
                </p>
              )}
              {checks?.map((c) => (
                <p key={c.name} className="flex items-start gap-2" data-status={c.status}>
                  <StepIcon status={c.status} />
                  <span>
                    {c.name}
                    {c.detail && <span className="text-muted-foreground block text-xs">{c.detail}</span>}
                  </span>
                </p>
              ))}
            </div>
          )}
          {phase.ok && rolesOpen && (
            <RoleGroups
              onDone={() => {
                setRolesOpen(false);
                void endEntraAutoSetupAction({});
              }}
            />
          )}
          {phase.ok && !rolesOpen && view.adEnabled && (
            <p className="text-muted-foreground text-sm">
              Roles come from the Active Directory groups mapped in Admin → Active Directory, for Microsoft sign-ins
              too.
            </p>
          )}
          {!phase.ok && (
            <div>
              <Button type="button" variant="outline" onClick={() => void start()}>
                Try again
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
