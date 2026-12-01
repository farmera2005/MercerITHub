"use client";

import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { SiteSetupView } from "../site-setup";
import { checkHttpsAction, saveSiteSettingsAction } from "../setup-actions";

type Tls = SiteSetupView["tls"];

const OPTIONS: Array<{ value: Tls; title: string; text: string }> = [
  {
    value: "cloudflare",
    title: "Let's Encrypt, through Cloudflare",
    text: "For a real domain whose DNS is on Cloudflare, even if the name only resolves inside the network. Needs a Cloudflare API token (Edit zone DNS, for that zone).",
  },
  {
    value: "custom",
    title: "Your own certificate",
    text: "From your internal CA or a certificate you bought. Paste it here (PEM, full chain) with its private key; replace it here before it expires.",
  },
  {
    value: "internal",
    title: "Caddy's own certificate authority",
    text: "Works anywhere, with no outside service. Install its root certificate on the PCs (for example by Group Policy) so browsers trust it.",
  },
  {
    value: "none",
    title: "No HTTPS for now",
    text: "Plain HTTP. Fine to start with, but Microsoft sign-in needs HTTPS.",
  },
];

export function SiteForm({ view }: { view: SiteSetupView }) {
  const router = useRouter();
  const [tls, setTls] = useState<Tls>(view.tls);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<{ ok: boolean; detail: string }>();

  if (view.onServer) {
    return (
      <Alert>
        <AlertDescription>
          <span>
            The address is set on the server (<code>APP_URL={view.url}</code> in <code>.env</code>), so it isn&apos;t
            changed here.
          </span>
        </AlertDescription>
      </Alert>
    );
  }

  async function runCheck() {
    setChecking(true);
    setCheck(undefined);
    const res = await checkHttpsAction({});
    setChecking(false);
    setCheck(res.ok ? res.data : { ok: false, detail: res.error });
  }

  async function save(form: FormData) {
    setPending(true);
    setError(undefined);
    setSaved(false);
    setCheck(undefined);
    const res = await saveSiteSettingsAction({
      host: String(form.get("host") ?? ""),
      tls,
      acmeEmail: String(form.get("acmeEmail") ?? ""),
      cloudflareToken: String(form.get("cloudflareToken") ?? ""),
      certificate: String(form.get("certificate") ?? ""),
      privateKey: String(form.get("privateKey") ?? ""),
    });
    setPending(false);
    if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
    setSaved(true);
    router.refresh();
    // Caddy picks up the new config within a second or two; Let's Encrypt can take longer.
    if (tls !== "none") setTimeout(runCheck, tls === "cloudflare" ? 8000 : 2500);
  }

  const httpsUrl = view.host && tls !== "none" ? `https://${view.host}` : undefined;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save(new FormData(e.currentTarget));
      }}
      className="grid max-w-2xl gap-5"
      aria-label="Address and HTTPS"
    >
      <div className="grid gap-1.5">
        <Label htmlFor="host">Address</Label>
        <Input
          id="host"
          name="host"
          defaultValue={view.host}
          placeholder="ithub.mercerlandmark.com"
          autoComplete="off"
        />
        <p className="text-muted-foreground text-xs">
          The name people will type, without https://. Create its DNS record on the internal DNS servers, pointing at
          this server.
        </p>
      </div>

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">HTTPS</legend>
        {OPTIONS.map((o) => (
          <label
            key={o.value}
            className="has-[:checked]:border-primary flex cursor-pointer gap-3 rounded-md border p-3"
          >
            <input
              type="radio"
              name="tls"
              value={o.value}
              checked={tls === o.value}
              onChange={() => setTls(o.value)}
              className="mt-1"
            />
            <span className="grid gap-0.5">
              <span className="text-sm font-medium">{o.title}</span>
              <span className="text-muted-foreground text-xs">{o.text}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {tls === "cloudflare" && (
        <div className="grid gap-4 rounded-md border p-3">
          <div className="grid gap-1.5">
            <Label htmlFor="acmeEmail">Email for certificate expiry notices</Label>
            <Input
              id="acmeEmail"
              name="acmeEmail"
              type="email"
              defaultValue={view.acmeEmail}
              placeholder="it@mercerlandmark.com"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cloudflareToken">Cloudflare API token</Label>
            <Input
              id="cloudflareToken"
              name="cloudflareToken"
              type="password"
              autoComplete="off"
              placeholder={view.hasCloudflareToken ? "Stored. Leave empty to keep it" : "Paste the token"}
            />
            <p className="text-muted-foreground text-xs">
              Cloudflare → My Profile → API Tokens → Create token → &quot;Edit zone DNS&quot;, for this one zone. Stored
              encrypted.
            </p>
          </div>
        </div>
      )}

      {tls === "custom" && (
        <div className="grid gap-4 rounded-md border p-3">
          <div className="grid gap-1.5">
            <Label htmlFor="certificate">Certificate (PEM, with the chain)</Label>
            <Textarea
              id="certificate"
              name="certificate"
              rows={4}
              className="font-mono text-xs"
              placeholder={view.hasCertificate ? "Stored. Leave empty to keep it" : "-----BEGIN CERTIFICATE-----"}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="privateKey">Private key (PEM, no passphrase)</Label>
            <Textarea
              id="privateKey"
              name="privateKey"
              rows={4}
              className="font-mono text-xs"
              placeholder={view.hasCertificate ? "Stored. Leave empty to keep it" : "-----BEGIN PRIVATE KEY-----"}
            />
            <p className="text-muted-foreground text-xs">
              Checked against the certificate and the address before saving. Stored encrypted.
            </p>
          </div>
        </div>
      )}

      {tls === "internal" && (
        <p className="text-muted-foreground text-sm">
          After saving, PCs can download the root certificate from{" "}
          <a href={view.rootCaPath} className="underline">
            {view.rootCaPath}
          </a>{" "}
          on this server (also over plain HTTP).
        </p>
      )}

      {!view.caddyManaged && (
        <p className="text-muted-foreground text-xs">
          This server doesn&apos;t run IT Hub&apos;s Caddy (development), so only the address is saved.
        </p>
      )}

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {saved && !error && (
        <Alert data-testid="site-saved">
          <AlertDescription>
            {tls === "none"
              ? "Saved. IT Hub stays on plain HTTP."
              : "Saved. Caddy is switching to HTTPS; this takes a few seconds (up to a minute for Let's Encrypt). You can carry on here: this address keeps working until you finish the setup."}
          </AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
        {view.tls !== "none" && view.host && (
          <Button type="button" variant="outline" disabled={checking} onClick={runCheck}>
            {checking ? "Checking…" : "Check HTTPS"}
          </Button>
        )}
      </div>

      {checking && (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" /> Checking HTTPS…
        </p>
      )}
      {check && (
        <div className="flex gap-2 text-sm" data-testid="https-check">
          {check.ok ? (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green-600" aria-label="OK" />
          ) : (
            <XCircle className="text-destructive mt-0.5 size-4 shrink-0" aria-label="Failed" />
          )}
          <span>
            {check.detail}
            {check.ok && httpsUrl && (
              <>
                {" "}
                Continue at{" "}
                <a href={`${httpsUrl}/setup/address`} className="font-medium underline">
                  {httpsUrl}
                </a>{" "}
                once its DNS record points here (you sign in again there), or carry on here.
              </>
            )}
          </span>
        </div>
      )}
    </form>
  );
}
