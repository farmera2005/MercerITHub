"use client";

import { CheckCircle2, CircleSlash, ExternalLink, Loader2, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CopyValue } from "@/components/copy-value";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import type { ConnectorStatus, TunnelCheck, TunnelView } from "../tunnel";
import { checkTunnelAction, saveTunnelAction, setTunnelEnabledAction } from "../tunnel-actions";

const STATE_LABEL: Record<ConnectorStatus["state"], string> = {
  connected: "Connected",
  starting: "Starting",
  connecting: "Not connected",
  failed: "Not connected",
  off: "Off",
  "not-running": "Connector not running",
};

function CheckIcon({ status }: { status: TunnelCheck["status"] }) {
  if (status === "ok") return <CheckCircle2 className="text-primary mt-0.5 size-4 shrink-0" aria-hidden />;
  if (status === "skipped") return <CircleSlash className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />;
  return <XCircle className="text-danger mt-0.5 size-4 shrink-0" aria-hidden />;
}

/** How remote access is doing: the connector, the last visit and the last refusal. */
function StatusPanel({ view }: { view: TunnelView }) {
  const router = useRouter();
  const [checks, setChecks] = useState<TunnelCheck[]>();
  const [busy, setBusy] = useState<"check" | "off">();
  const [error, setError] = useState<string>();
  const c = view.connector;
  const ok = c?.state === "connected";

  async function check() {
    setBusy("check");
    setError(undefined);
    const r = await checkTunnelAction({});
    setBusy(undefined);
    if (!r.ok) return setError(r.error);
    setChecks(r.data);
  }

  async function turnOff() {
    setBusy("off");
    const r = await setTunnelEnabledAction({ enabled: false });
    setBusy(undefined);
    if (!r.ok) return setError(r.error);
    router.refresh();
  }

  return (
    <section className="grid gap-3 rounded-md border p-4" aria-label="Status" data-testid="tunnel-status">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-medium">Remote access is on</h2>
        {c ? (
          <Badge variant={ok ? "default" : "secondary"} data-testid="tunnel-connector" data-state={c.state}>
            {STATE_LABEL[c.state]}
            {ok && ` (${c.connections})`}
          </Badge>
        ) : (
          <Badge variant="secondary" data-testid="tunnel-connector" data-state="unmanaged">
            No connector here
          </Badge>
        )}
        {view.internetUrl && (
          <a
            href={view.internetUrl}
            target="_blank"
            rel="noreferrer"
            className="text-primary inline-flex items-center gap-1 text-sm font-medium underline"
          >
            {view.internetUrl}
            <ExternalLink className="size-3.5" aria-hidden />
          </a>
        )}
      </div>
      {c && !ok && c.message && <p className="text-sm">{c.message}</p>}
      {!c && (
        <p className="text-muted-foreground text-sm">
          IT Hub runs the connector in the Docker install. Here (development) the settings are saved, but no connector
          runs.
        </p>
      )}
      <dl className="grid gap-1 text-sm sm:grid-cols-[10rem_1fr]">
        <dt className="text-muted-foreground">Last visit</dt>
        <dd data-testid="tunnel-last-visit">
          {view.lastVisit
            ? `${formatDateTime(view.lastVisit.at)}${view.lastVisit.email ? `, ${view.lastVisit.email}` : ""}`
            : "None yet"}
        </dd>
        {view.lastRefusal && (
          <>
            <dt className="text-muted-foreground">Last refused</dt>
            <dd data-testid="tunnel-last-refusal">
              {formatDateTime(view.lastRefusal.at)}
              {view.lastRefusal.path && <code className="ml-1 text-xs">{view.lastRefusal.path}</code>}
              <span className="text-muted-foreground block text-xs">{view.lastRefusal.reason}</span>
            </dd>
          </>
        )}
      </dl>
      {error && <p className="text-danger text-sm">{error}</p>}
      {checks && (
        <ul className="grid gap-1.5 text-sm" data-testid="tunnel-checks">
          {checks.map((x) => (
            <li key={x.name} className="flex items-start gap-2" data-status={x.status}>
              <CheckIcon status={x.status} />
              <span>
                {x.name}
                {x.detail && <span className="text-muted-foreground block text-xs">{x.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="outline" disabled={!!busy} onClick={() => void check()}>
          {busy === "check" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          Check it
        </Button>
        <Button type="button" variant="ghost" disabled={!!busy} onClick={() => void turnOff()}>
          Turn off remote access
        </Button>
      </div>
    </section>
  );
}

/** What to do in the Cloudflare dashboard, with the values to enter. */
function CloudflareSteps({ view, host }: { view: TunnelView; host: string }) {
  const hostname = host || "ithub.example.com";
  return (
    <ol className="grid gap-4 text-sm" data-testid="tunnel-steps">
      <li className="grid gap-1.5">
        <h3 className="font-medium">1. Create the tunnel</h3>
        <p>
          In the Cloudflare dashboard, open <strong>Zero Trust</strong> → <strong>Networks</strong> →{" "}
          <strong>Tunnels</strong> → <strong>Create a tunnel</strong>. Choose <strong>Cloudflared</strong> and name it,
          for example <CopyValue value="it-hub" />. Cloudflare then shows a command to install the connector, with the
          tunnel token in it: copy any of them and paste it below. Don&apos;t run it anywhere; IT Hub runs the
          connector.
        </p>
      </li>
      <li className="grid gap-1.5">
        <h3 className="font-medium">2. Publish IT Hub on the tunnel</h3>
        <p>
          On the tunnel&apos;s next page (<strong>Public hostname</strong>, called{" "}
          <strong>Published application routes</strong> in newer dashboards), add one:
        </p>
        <ul className="grid list-disc gap-1 pl-5">
          <li>
            Hostname: <CopyValue value={hostname} label="tunnel-hostname" /> (a subdomain of a domain on Cloudflare).
            {view.siteHost && (
              <>
                {" "}
                It can be the same as IT Hub&apos;s address inside the office (<code>{view.siteHost}</code>) if your
                internal DNS keeps sending people there to this server.
              </>
            )}
          </li>
          <li>
            Service: type <strong>HTTP</strong>, URL{" "}
            <CopyValue value={view.serviceUrl.replace(/^http:\/\//, "")} label="tunnel-service" />. Nothing else to
            change.
          </li>
        </ul>
      </li>
      <li className="grid gap-1.5">
        <h3 className="font-medium">3. Make people sign in first (Cloudflare Access)</h3>
        <p>
          Open <strong>Zero Trust</strong> → <strong>Access</strong> → <strong>Applications</strong> →{" "}
          <strong>Add an application</strong> → <strong>Self-hosted</strong>:
        </p>
        <ul className="grid list-disc gap-1 pl-5">
          <li>
            Name <CopyValue value="IT Hub" />, public hostname <CopyValue value={hostname} />, no path: it covers the
            whole site.
          </li>
          <li>
            A policy with action <strong>Allow</strong>, including <strong>Emails ending in</strong> your company&apos;s
            domain, or a Microsoft Entra ID group once Entra ID is a login method (Zero Trust → Settings →
            Authentication). Session duration: 24 hours.
          </li>
          <li>
            Save, then copy two values for step 4: the application&apos;s{" "}
            <strong>Application Audience (AUD) Tag</strong> (on its overview), and your <strong>team domain</strong>{" "}
            (Zero Trust → Settings → Custom Pages, like <code>yourteam.cloudflareaccess.com</code>).
          </li>
        </ul>
        <p className="text-muted-foreground text-xs">
          IT Hub refuses anything from the tunnel without a valid Access sign-in for this application, so the site is
          never on the internet without Access. When the Teams bot arrives (Phase 4), one more rule appears here: a
          Bypass for the address Microsoft calls.
        </p>
      </li>
    </ol>
  );
}

export function TunnelForm({ view }: { view: TunnelView }) {
  const router = useRouter();
  const [host, setHost] = useState(view.host);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<string>();

  async function save(form: FormData, enabled: boolean) {
    setPending(true);
    setError(undefined);
    setSaved(undefined);
    const res = await saveTunnelAction({
      host: String(form.get("host") ?? ""),
      accessTeam: String(form.get("accessTeam") ?? ""),
      accessAud: String(form.get("accessAud") ?? ""),
      token: String(form.get("token") ?? ""),
      linksUseInternet: form.get("linksUseInternet") === "on",
      enabled,
    });
    setPending(false);
    if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
    setSaved(res.data.enabled ? "Saved. Remote access is on: the connector starts within a few seconds." : "Saved.");
    router.refresh();
  }

  return (
    <div className="grid max-w-3xl gap-6">
      {view.enabled && <StatusPanel view={view} />}

      {view.entraRedirectUri && (
        <Alert data-testid="tunnel-entra-redirect">
          <AlertDescription>
            <span>
              Microsoft sign-in at the internet address needs it as a redirect URI in the app registration:{" "}
              <CopyValue value={view.entraRedirectUri} />. Run <strong>Set it up for me</strong> again in Admin →
              Microsoft sign-in to add it, or add it there by hand.
            </span>
          </AlertDescription>
        </Alert>
      )}

      <section className="grid gap-4 rounded-md border p-4" aria-label="In Cloudflare">
        <h2 className="font-medium">In Cloudflare</h2>
        <CloudflareSteps view={view} host={host} />
      </section>

      <form
        method="post"
        onSubmit={(e) => {
          e.preventDefault();
          const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
          void save(new FormData(e.currentTarget), submitter?.value === "off" ? false : true);
        }}
        className="grid gap-5 rounded-md border p-4"
        aria-label="Remote access settings"
      >
        <h2 className="font-medium">4. Paste it here</h2>
        <div className="grid gap-1.5">
          <Label htmlFor="token">Tunnel token</Label>
          <Textarea
            id="token"
            name="token"
            rows={3}
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-xs"
            placeholder={
              view.hasToken ? "Saved. Paste a new one only to replace it." : "eyJ… (or the whole install command)"
            }
          />
          <p className="text-muted-foreground text-xs" data-testid="tunnel-token-state">
            {view.tokenSource === "server"
              ? "Set on the server (the cloudflare_tunnel_token secret file); that one is used."
              : view.hasToken
                ? `Saved, encrypted${view.tunnelId ? ` (tunnel ${view.tunnelId})` : ""}.`
                : "IT Hub finds the token in whatever you paste from the tunnel's install page."}
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="host">Internet address (the public hostname)</Label>
          <Input
            id="host"
            name="host"
            value={host}
            onChange={(e) => setHost(e.target.value.trim().toLowerCase())}
            placeholder="ithub.example.com"
            autoComplete="off"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="accessTeam">Team domain</Label>
            <Input
              id="accessTeam"
              name="accessTeam"
              defaultValue={view.accessTeam}
              placeholder="yourteam.cloudflareaccess.com"
              autoComplete="off"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="accessAud">Application Audience (AUD) tag</Label>
            <Input
              id="accessAud"
              name="accessAud"
              defaultValue={view.accessAud}
              placeholder="64 letters and digits"
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-xs"
            />
          </div>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="linksUseInternet" defaultChecked={view.linksUseInternet} className="mt-1" />
          <span>
            Use the internet address in emails and notifications
            <span className="text-muted-foreground block text-xs">
              Links then work from anywhere. Inside the office they go through Cloudflare too.
            </span>
          </span>
        </label>
        {error && (
          <Alert variant="destructive">
            <AlertDescription data-testid="tunnel-error">{error}</AlertDescription>
          </Alert>
        )}
        {saved && (
          <p className="text-primary text-sm" data-testid="tunnel-saved">
            {saved}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" value="on" disabled={pending}>
            {pending ? "Saving…" : view.enabled ? "Save" : "Save and turn on"}
          </Button>
          {!view.enabled && (
            <Button type="submit" value="off" variant="outline" disabled={pending}>
              Save without turning it on
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
