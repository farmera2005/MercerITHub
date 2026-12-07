"use client";

import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { CopyValue } from "@/components/copy-value";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RefreshWhilePending } from "@/features/docs/export/refresh-while-pending";
import { formatDateTime } from "@/lib/format";
import type { ActionResult } from "@/server/actions";
import type { NinjaOneCheck, NinjaOneView } from "../service";
import {
  checkNinjaOneAction,
  pullNinjaOneNowAction,
  saveNinjaOneConnectionAction,
  saveNinjaOneScopeAction,
  setNinjaOnePullAction,
  startNinjaOneImportAction,
} from "../actions";
import { countsLine } from "../counts";

const selectClass =
  "border-input bg-background h-9 w-full rounded-md border px-3 text-sm shadow-xs focus-visible:ring-[3px] focus-visible:outline-none";

const JOB_STATUS: Record<string, { label: string; variant: "outline" | "secondary" | "destructive" }> = {
  QUEUED: { label: "Queued", variant: "outline" },
  RUNNING: { label: "Running", variant: "outline" },
  SUCCEEDED: { label: "Finished", variant: "secondary" },
  FAILED: { label: "Failed", variant: "destructive" },
  CANCELLED: { label: "Cancelled", variant: "outline" },
};

const errorOf = (r: Extract<ActionResult<unknown>, { ok: false }>) =>
  r.fieldErrors ? Object.values(r.fieldErrors).join(" ") : r.error;

function Section({ n, title, children, label }: { n: number; title: string; children: ReactNode; label?: string }) {
  return (
    <section className="grid gap-3 rounded-md border p-4" aria-label={label ?? title}>
      <h2 className="font-medium">
        {n}. {title}
      </h2>
      {children}
    </section>
  );
}

function CheckResult({ check }: { check: NinjaOneCheck }) {
  return (
    <p className="flex items-start gap-2 text-sm" data-testid="ninjaone-check" data-ok={String(check.ok)}>
      {check.ok ? (
        <CheckCircle2 className="text-primary mt-0.5 size-4 shrink-0" aria-hidden />
      ) : (
        <XCircle className="text-danger mt-0.5 size-4 shrink-0" aria-hidden />
      )}
      {check.message}
    </p>
  );
}

/** Step 1, in NinjaOne. */
function CreateAppStep() {
  return (
    <Section n={1} title="Create an API app in NinjaOne">
      <ol className="grid list-decimal gap-1 pl-5 text-sm">
        <li>
          In NinjaOne, go to <strong>Administration</strong> → <strong>Apps</strong> → <strong>API</strong> →{" "}
          <strong>Client App IDs</strong> and select <strong>Add client app ID</strong>.
        </li>
        <li>
          <strong>Application platform</strong>: <strong>API Services (machine-to-machine)</strong>. Name it, for
          example <CopyValue value="IT Hub" />.
        </li>
        <li>
          <strong>Scopes</strong>: <strong>Monitoring</strong> only (IT Hub only reads).{" "}
          <strong>Allowed grant types</strong>: <strong>Client Credentials</strong>.
        </li>
        <li>
          Save, then copy the <strong>Client ID</strong> and the <strong>Client Secret</strong> into step 2. NinjaOne
          shows the secret only once.
        </li>
      </ol>
      <p className="text-muted-foreground text-xs">
        IT Hub never writes to NinjaOne. It needs to reach your NinjaOne address over HTTPS (port 443).
      </p>
    </Section>
  );
}

function ConnectionStep({ view }: { view: NinjaOneView }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"save" | "check">();
  const [error, setError] = useState<string>();
  const [check, setCheck] = useState<NinjaOneCheck>();

  async function save(el: HTMLFormElement) {
    const form = new FormData(el);
    setBusy("save");
    setError(undefined);
    setCheck(undefined);
    const r = await saveNinjaOneConnectionAction({
      url: String(form.get("url") ?? ""),
      clientId: String(form.get("clientId") ?? ""),
      clientSecret: String(form.get("clientSecret") ?? ""),
    });
    setBusy(undefined);
    if (!r.ok) return setError(errorOf(r));
    // Saved: the box shows "Saved" again rather than the secret's dots.
    const secret = el.elements.namedItem("clientSecret");
    if (secret instanceof HTMLInputElement) secret.value = "";
    setCheck(r.data);
    router.refresh();
  }

  async function recheck() {
    setBusy("check");
    setError(undefined);
    const r = await checkNinjaOneAction({});
    setBusy(undefined);
    if (!r.ok) return setError(errorOf(r));
    setCheck(r.data);
    router.refresh();
  }

  return (
    <Section n={2} title="Connect">
      <form
        method="post"
        aria-label="NinjaOne connection"
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save(e.currentTarget);
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="n1-url">NinjaOne address</Label>
          <Input
            id="n1-url"
            name="url"
            defaultValue={view.url}
            placeholder="https://app.ninjarmm.com"
            autoComplete="off"
            required
          />
          <p className="text-muted-foreground text-xs">
            Where you sign in to NinjaOne, for example app.ninjarmm.com, us2.ninjarmm.com, eu.ninjarmm.com or
            ca.ninjarmm.com.
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="n1-client-id">Client ID</Label>
          <Input id="n1-client-id" name="clientId" defaultValue={view.clientId} autoComplete="off" required />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="n1-secret">Client secret</Label>
          <Input
            id="n1-secret"
            name="clientSecret"
            type="password"
            autoComplete="off"
            placeholder={view.hasSecret ? "Saved. Enter a new one only to replace it." : ""}
          />
          <p className="text-muted-foreground text-xs" data-testid="ninjaone-secret-state">
            {view.secretSource === "server"
              ? "Set on the server (the ninjaone_client_secret secret file); that one is used."
              : view.hasSecret
                ? "Saved, encrypted."
                : "Stored encrypted; never shown again."}
          </p>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription data-testid="ninjaone-error">{error}</AlertDescription>
          </Alert>
        )}
        {check && <CheckResult check={check} />}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!!busy}>
            {busy === "save" && <Loader2 className="size-4 animate-spin" aria-hidden />}
            Save and check
          </Button>
          {view.connected && (
            <Button type="button" variant="outline" disabled={!!busy} onClick={() => void recheck()}>
              {busy === "check" && <Loader2 className="size-4 animate-spin" aria-hidden />}
              Check again
            </Button>
          )}
        </div>
      </form>
    </Section>
  );
}

function ScopeStep({ view }: { view: NinjaOneView }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const boards = view.boards?.boards ?? [];

  async function save(form: FormData) {
    setBusy(true);
    setError(undefined);
    setSaved(false);
    const r = await saveNinjaOneScopeAction({
      boardId: Number(form.get("boardId") ?? 0),
      since: String(form.get("since") ?? ""),
    });
    setBusy(false);
    if (!r.ok) return setError(errorOf(r));
    setSaved(true);
    router.refresh();
  }

  return (
    <Section n={3} title="Choose what comes over">
      {!view.connected || !boards.length ? (
        <p className="text-muted-foreground text-sm">Connect first: the boards come from NinjaOne.</p>
      ) : (
        <form
          method="post"
          aria-label="What comes over"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save(new FormData(e.currentTarget));
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="n1-board">Board</Label>
            <select id="n1-board" name="boardId" className={selectClass} defaultValue={view.boardId ?? ""} required>
              <option value="" disabled>
                Pick a board
              </option>
              {boards.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                  {b.ticketCount !== undefined ? ` (${b.ticketCount} tickets)` : ""}
                </option>
              ))}
            </select>
            <p className="text-muted-foreground text-xs">
              IT Hub brings over the tickets this board lists. <strong>All tickets</strong> brings everything, open and
              closed.
            </p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="n1-since">Created on or after</Label>
            <Input id="n1-since" name="since" type="date" defaultValue={view.since} className="w-48" />
            <p className="text-muted-foreground text-xs">Leave it empty to bring the whole history.</p>
          </div>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {saved && (
            <p className="text-primary text-sm" data-testid="ninjaone-scope-saved">
              Saved.
            </p>
          )}
          <div>
            <Button type="submit" variant="outline" disabled={busy}>
              Save
            </Button>
          </div>
        </form>
      )}
    </Section>
  );
}

function ImportStep({ view, canImport }: { view: NinjaOneView; canImport: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function start() {
    setBusy(true);
    setError(undefined);
    const r = await startNinjaOneImportAction({});
    setBusy(false);
    if (!r.ok) return setError(errorOf(r));
    router.refresh();
  }

  return (
    <Section n={4} title="Import now">
      <RefreshWhilePending pending={view.importRunning} />
      <p className="text-sm">
        Brings every ticket on the board over, with its comments, as IT Hub tickets in the Service Desk group. Nobody is
        notified and no SLA clocks start. Safe to run again: tickets already here are updated, never duplicated.
      </p>
      <p className="text-sm" data-testid="ninjaone-imported">
        {view.imported ? `${view.imported} ticket(s) brought over so far.` : "Nothing brought over yet."}
      </p>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div>
        <Button
          type="button"
          disabled={busy || !view.ready || view.importRunning || !canImport}
          onClick={() => void start()}
        >
          {(busy || view.importRunning) && <Loader2 className="size-4 animate-spin" aria-hidden />}
          {view.importRunning ? "Importing…" : view.imported ? "Import again" : "Import now"}
        </Button>
      </div>
      {!canImport && <p className="text-muted-foreground text-xs">Starting an import needs the Admin role.</p>}
      {view.imports.length > 0 && (
        <ul className="grid gap-1.5 text-sm" data-testid="ninjaone-imports">
          {view.imports.map((j) => (
            <li key={j.id} className="flex flex-wrap items-center gap-2">
              <Badge variant={JOB_STATUS[j.status]?.variant ?? "outline"}>
                {JOB_STATUS[j.status]?.label ?? j.status}
              </Badge>
              <span>{formatDateTime(j.createdAt)}</span>
              {j.counts && <span className="text-muted-foreground">{countsLine(j.counts)}</span>}
              {j.error && <span className="text-danger">{j.error}</span>}
              <Link href={`/admin/imports/${j.id}`} className="text-primary hover:underline">
                Report
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function PullStep({ view }: { view: NinjaOneView }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [queued, setQueued] = useState(false);
  const state = view.pull.state;

  async function pullNow() {
    setBusy(true);
    setError(undefined);
    const r = await pullNinjaOneNowAction({});
    setBusy(false);
    if (!r.ok) return setError(errorOf(r));
    setQueued(true);
  }

  async function save(form: FormData) {
    setBusy(true);
    setError(undefined);
    const r = await setNinjaOnePullAction({
      enabled: form.get("enabled") === "on",
      minutes: Number(form.get("minutes") ?? 5),
    });
    setBusy(false);
    if (!r.ok) return setError(errorOf(r));
    router.refresh();
  }

  return (
    <Section n={5} title="Keep pulling until the switch-over" label="Keep pulling">
      <p className="text-sm">
        While people still work in NinjaOne, IT Hub checks it for new and changed tickets and brings them over. Turn it
        off once everyone works in IT Hub. A change made in NinjaOne overwrites that field here; comments are added
        once.
      </p>
      <form
        method="post"
        aria-label="Keep pulling"
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save(new FormData(e.currentTarget));
        }}
      >
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="enabled"
            defaultChecked={view.pull.enabled}
            disabled={!view.importSucceeded && !view.pull.enabled}
          />
          Keep pulling from NinjaOne every
          <Input
            name="minutes"
            type="number"
            min={5}
            max={60}
            defaultValue={view.pull.minutes}
            className="h-8 w-20"
            aria-label="Minutes between pulls"
          />
          minutes
        </label>
        {!view.importSucceeded && (
          <p className="text-muted-foreground text-xs">
            Run Import now first; pulling then keeps the tickets up to date.
          </p>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="outline" disabled={busy}>
            Save
          </Button>
          {view.pull.enabled && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void pullNow()}>
              Pull now
            </Button>
          )}
          {queued && (
            <span className="text-muted-foreground text-sm" data-testid="ninjaone-pull-queued">
              Pulling; reload in a moment to see it.
            </span>
          )}
        </div>
      </form>
      {view.pull.enabled && (
        <dl className="grid gap-1 text-sm sm:grid-cols-[10rem_1fr]" data-testid="ninjaone-pull-state">
          <dt className="text-muted-foreground">Last pull</dt>
          <dd>
            {state?.lastSuccessAt ? formatDateTime(state.lastSuccessAt) : "Not yet (within a minute or two)"}
            {state?.counts && <span className="text-muted-foreground block text-xs">{countsLine(state.counts)}</span>}
          </dd>
          {state?.lastError && (
            <>
              <dt className="text-muted-foreground">Last attempt failed</dt>
              <dd className="text-danger">
                {formatDateTime(state.lastAttemptAt)}: {state.lastError}
              </dd>
            </>
          )}
        </dl>
      )}
    </Section>
  );
}

export function NinjaOneForm({ view, canImport }: { view: NinjaOneView; canImport: boolean }) {
  return (
    <div className="grid max-w-3xl gap-6">
      <CreateAppStep />
      <ConnectionStep view={view} />
      <ScopeStep view={view} />
      <ImportStep view={view} canImport={canImport} />
      <PullStep view={view} />
    </div>
  );
}
