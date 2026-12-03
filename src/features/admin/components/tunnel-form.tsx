"use client";

import { CheckCircle2, CircleSlash, ExternalLink, Loader2, TriangleAlert, XCircle } from "lucide-react";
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
  if (status === "warning") return <TriangleAlert className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />;
  return <XCircle className="text-danger mt-0.5 size-4 shrink-0" aria-hidden />;
}

/** Cloudflare asks for a hostname as a subdomain plus a domain picked from a list. */
function splitHostname(host: string): { subdomain: string; domain: string } {
  const labels = host.split(".");
  if (labels.length <= 2) return { subdomain: "", domain: host };
  return { subdomain: labels[0] ?? "", domain: labels.slice(1).join(".") };
}

function HostnameFields({ host, label }: { host: string; label?: string }) {
  const { subdomain, domain } = splitHostname(host);
  return (
    <>
      {subdomain ? (
        <>
          subdomain <CopyValue value={subdomain} label={label && `${label}-subdomain`} />,{" "}
        </>
      ) : (
        "no subdomain, "
      )}
      <strong>Domain</strong> <CopyValue value={domain} label={label && `${label}-domain`} />
    </>
  );
}

/** How remote access is doing: the connector and the last visit. */
function StatusPanel({ view }: { view: TunnelView }) {
  const router = useRouter();
  const [checks, setChecks] = useState<TunnelCheck[]>();
  const [busy, setBusy] = useState<"check" | "off">();
  const [error, setError] = useState<string>();
  const c = view.connector;
  const ok = c?.state === "connected";
  const visit = view.lastVisit;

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
        <dd data-testid="tunnel-last-visit" data-access={visit ? String(visit.access) : undefined}>
          {!visit
            ? "None yet"
            : visit.access
              ? `${formatDateTime(visit.at)}, signed in with Cloudflare Access${visit.email ? ` (${visit.email})` : ""}`
              : `${formatDateTime(visit.at)}, without a Cloudflare Access sign-in`}
          {visit && !visit.access && (
            <span className="text-warning flex items-start gap-1 text-xs">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              Anyone on the internet gets IT Hub&apos;s sign-in page. Add the Access application (step 3).
            </span>
          )}
        </dd>
        <dt className="text-muted-foreground">Microsoft sign-in</dt>
        <dd data-testid="tunnel-microsoft" data-here={String(view.microsoftAtInternet)}>
          {view.microsoftAtInternet
            ? `At ${view.internetUrl}, over Cloudflare's HTTPS. The sign-in page inside the office sends people there.`
            : `Moves to ${view.internetUrl} after the first visit through the tunnel. Until then, at the office address.`}
        </dd>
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

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="grid gap-1.5">
      <h3 className="font-medium">
        {n}. {title}
      </h3>
      {children}
    </li>
  );
}

/** Step 1, in the Cloudflare dashboard (its menus as of December 2026). */
function CreateTunnelStep() {
  return (
    <ol className="grid gap-4 text-sm" data-testid="tunnel-steps-create">
      <Step n={1} title="Create the tunnel in Cloudflare">
        <p>
          In the Cloudflare dashboard, go to <strong>Networking</strong> → <strong>Tunnels</strong> and select{" "}
          <strong>Create Tunnel</strong>. Enter a name, for example <CopyValue value="it-hub" />, and select{" "}
          <strong>Create Tunnel</strong>.
        </p>
        <p>
          Under <strong>Setup Environment</strong>, pick any operating system (<strong>Docker</strong> is fine; only the
          token in the command matters). Copy the command under <strong>Install and Run</strong> and paste it in step 2.
          Don&apos;t run it: IT Hub runs the connector. Keep Cloudflare&apos;s page open.
        </p>
      </Step>
    </ol>
  );
}

/** Steps 3 and 4, in the Cloudflare dashboard, with the values to enter. */
function PublishSteps({ view, host }: { view: TunnelView; host: string }) {
  const hostname = host || "ithub.example.com";
  const { domain } = splitHostname(hostname);
  return (
    <ol className="grid gap-4 text-sm" data-testid="tunnel-steps" start={3}>
      <Step n={3} title="Make people sign in first (Cloudflare Access)">
        <p>
          Recommended, and before step 4: until it&apos;s there, anyone on the internet reaches IT Hub&apos;s sign-in
          page. In the Cloudflare dashboard, go to <strong>Zero Trust</strong> → <strong>Access controls</strong> →{" "}
          <strong>Applications</strong> and select <strong>Create new application</strong> →{" "}
          <strong>Self-hosted and private</strong>.
        </p>
        <ul className="grid list-disc gap-1 pl-5">
          <li>
            Select <strong>Add public hostname</strong>: <HostnameFields host={hostname} />, no path, so it covers the
            whole site.
          </li>
          <li>
            Under <strong>Access policies</strong>, create a policy with the action <strong>Allow</strong> and an{" "}
            <strong>Include</strong> rule: <strong>Emails ending in</strong> <CopyValue value={`@${domain}`} /> (your
            company&apos;s email domain).
          </li>
          <li>
            For signing in, <strong>One-time PIN</strong> (a code by email) works with no setup. To use Microsoft
            accounts instead, add Microsoft Entra ID as an identity provider in Zero Trust first.
          </li>
          <li>
            Choose a <strong>Session Duration</strong> (24 hours is usual), then select <strong>Create</strong>.
          </li>
        </ul>
        <p className="text-muted-foreground text-xs">
          IT Hub needs nothing back from this. Once people visit, the status above shows whether they came signed in.
          When the Teams bot arrives (Phase 4), one more rule appears here: a Bypass for the address Microsoft calls.
        </p>
      </Step>
      <Step n={4} title="Publish IT Hub on the tunnel">
        <p>
          In <strong>Networking</strong> → <strong>Tunnels</strong>, select the tunnel (or <strong>Continue</strong>{" "}
          from step 2). On the <strong>Routes</strong> tab, select <strong>Add route</strong> →{" "}
          <strong>Published application</strong>:
        </p>
        <ul className="grid list-disc gap-1 pl-5">
          <li>
            <HostnameFields host={hostname} label="tunnel-hostname" />
            {view.siteHost && view.siteHost !== hostname && (
              <span className="text-muted-foreground block text-xs">
                This can also be IT Hub&apos;s address inside the office (<code>{view.siteHost}</code>), if that name is
                in a domain on Cloudflare: your internal DNS keeps sending people inside straight to this server.
              </span>
            )}
          </li>
          <li>
            <strong>Service URL</strong> <CopyValue value={view.serviceUrl} label="tunnel-service" />
          </li>
        </ul>
        <p>
          Save the route; Cloudflare adds the DNS record. Then open <code>https://{hostname}</code> from outside the
          office (a phone off Wi-Fi works): Cloudflare asks you to sign in, then IT Hub&apos;s sign-in page appears.
        </p>
      </Step>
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
      token: String(form.get("token") ?? ""),
      linksUseInternet: form.get("linksUseInternet") === "on",
      enabled,
    });
    setPending(false);
    if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
    setSaved(
      res.data.enabled
        ? "Saved. Remote access is on: the connector starts within a few seconds. When the status says Connected, select Continue in Cloudflare. Microsoft sign-in moves to the internet address after the first visit through it."
        : "Saved.",
    );
    router.refresh();
  }

  return (
    <div className="grid max-w-3xl gap-6">
      {view.enabled && <StatusPanel view={view} />}

      {view.entraRedirectUri && (
        <Alert data-testid="tunnel-entra-redirect">
          <AlertDescription>
            <span>
              With remote access on, Microsoft sign-in happens at the internet address, so Microsoft needs its redirect
              URI in the app registration: <CopyValue value={view.entraRedirectUri} />. Run{" "}
              <strong>Set it up for me</strong> again in Admin → Microsoft sign-in to add it, or add it there by hand
              (Authentication, platform Web), before the first visit through the tunnel.
            </span>
          </AlertDescription>
        </Alert>
      )}

      <section className="grid gap-4 rounded-md border p-4" aria-label="Create the tunnel">
        <CreateTunnelStep />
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
        <h3 className="text-sm font-medium">2. Paste it here and turn it on</h3>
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
              view.hasToken
                ? "Saved. Paste a new one only to replace it."
                : "The command from step 1 (or just its eyJ… token)"
            }
          />
          <p className="text-muted-foreground text-xs" data-testid="tunnel-token-state">
            {view.tokenSource === "server"
              ? "Set on the server (the cloudflare_tunnel_token secret file); that one is used."
              : view.hasToken
                ? `Saved, encrypted${view.tunnelId ? ` (tunnel ${view.tunnelId})` : ""}.`
                : "IT Hub finds the token in the command."}
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="host">Internet address</Label>
          <Input
            id="host"
            name="host"
            value={host}
            onChange={(e) => setHost(e.target.value.trim().toLowerCase())}
            placeholder="ithub.example.com"
            autoComplete="off"
          />
          <p className="text-muted-foreground text-xs">
            The hostname people will use from outside, in a domain on Cloudflare. You publish it in step 4.
          </p>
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

      <section className="grid gap-4 rounded-md border p-4" aria-label="Publish it">
        <PublishSteps view={view} host={host} />
      </section>
    </div>
  );
}
