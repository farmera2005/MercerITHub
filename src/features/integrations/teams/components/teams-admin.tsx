"use client";

import { CheckCircle2, CircleAlert, Download, Loader2, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { CopyValue } from "@/components/copy-value";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateTime } from "@/lib/format";
import type { ActionResult } from "@/server/actions";
import { saveTeamsBotAction, saveTeamsChannelsAction, sendTeamsTestAction, setTeamsEnabledAction } from "../actions";
import type { TeamsAdminView } from "../service";
import { TAB_SCOPE, TEAMS_CLIENT_IDS } from "../sign-on";

const selectClass =
  "border-input bg-background h-9 w-full rounded-md border px-3 text-sm shadow-xs focus-visible:ring-[3px] focus-visible:outline-none";

const errorOf = (r: Extract<ActionResult<unknown>, { ok: false }>) =>
  r.fieldErrors ? Object.values(r.fieldErrors).join(" ") : r.error;

function Section({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="grid gap-3 rounded-md border p-4" aria-label={title}>
      <h2 className="font-medium">
        {n}. {title}
      </h2>
      {children}
    </section>
  );
}

function Done({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {ok ? (
        <CheckCircle2 className="text-primary mt-0.5 size-4 shrink-0" aria-hidden />
      ) : (
        <CircleAlert className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />
      )}
      <span>{children}</span>
    </li>
  );
}

function Prerequisites({ v }: { v: TeamsAdminView }) {
  return (
    <Section n={1} title="What's needed first">
      <ul className="grid gap-1.5" data-testid="teams-prerequisites">
        <Done ok={v.prerequisites.remoteAccess}>
          {v.internetUrl ? (
            <>
              <strong>Remote access</strong> is on: Teams reaches IT Hub at <CopyValue value={v.internetUrl} />
              {!v.prerequisites.remoteAccessWorks && " (no visit has come through it yet)"}.
            </>
          ) : (
            <>
              <strong>Remote access</strong> isn’t on yet: Teams reaches IT Hub through the Cloudflare Tunnel.{" "}
              <Link href="/admin/remote-access" className="underline">
                Set it up
              </Link>
              .
            </>
          )}
        </Done>
        <Done ok={v.prerequisites.microsoftSignIn}>
          <strong>Microsoft sign-in</strong> {v.prerequisites.microsoftSignIn ? "is set up" : "isn’t set up yet"}: the
          bot is registered in its tenant, and the tab signs people in with it.{" "}
          {!v.prerequisites.microsoftSignIn && (
            <Link href="/admin/microsoft" className="underline">
              Set it up
            </Link>
          )}
        </Done>
      </ul>
    </Section>
  );
}

function BotStep({ v }: { v: TeamsAdminView }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();

  async function save(el: HTMLFormElement) {
    const form = new FormData(el);
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    const r = await saveTeamsBotAction({
      botAppId: String(form.get("botAppId") ?? ""),
      secret: String(form.get("secret") ?? ""),
    });
    setBusy(false);
    if (!r.ok) return setError(errorOf(r));
    const secret = el.elements.namedItem("secret");
    if (secret instanceof HTMLInputElement) secret.value = "";
    setMessage(r.data.message);
    router.refresh();
  }

  async function toggle(enabled: boolean) {
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    const r = await setTeamsEnabledAction({ enabled });
    setBusy(false);
    if (!r.ok) return setError(errorOf(r));
    router.refresh();
  }

  return (
    <Section n={2} title="Register the bot">
      <ol className="grid list-decimal gap-1 pl-5 text-sm">
        <li>
          In the <strong>Teams Developer Portal</strong> (dev.teams.microsoft.com), go to <strong>Tools</strong> →{" "}
          <strong>Bot management</strong> and select <strong>New Bot</strong>. Name it, for example{" "}
          <CopyValue value="IT Hub" />. (Or create an <strong>Azure Bot</strong> resource, type{" "}
          <strong>Single Tenant</strong>, if you’d rather keep it in Azure.)
        </li>
        <li>
          In the bot’s <strong>Configure</strong> page, set the <strong>Endpoint address</strong> to the messaging
          endpoint in step 3, and tick <strong>Microsoft Teams</strong> under channels.
        </li>
        <li>
          Under <strong>Client secrets</strong>, select <strong>Add a client secret for your bot</strong>, and copy it
          below. Copy the bot’s <strong>app ID</strong> (Bot ID) too.
        </li>
      </ol>
      <form
        method="post"
        aria-label="Teams bot"
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save(e.currentTarget);
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="teams-app-id">Bot app ID</Label>
            <Input
              id="teams-app-id"
              name="botAppId"
              defaultValue={v.botAppId}
              placeholder="00000000-0000-0000-0000-000000000000"
              required
              autoComplete="off"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="teams-secret">Client secret</Label>
            <Input
              id="teams-secret"
              name="secret"
              type="password"
              autoComplete="new-password"
              placeholder={v.hasSecret ? "Saved: leave blank to keep it" : ""}
              disabled={v.secretFromServer}
            />
            {v.secretFromServer && (
              <p className="text-muted-foreground text-xs">Set on the server (a Docker secret); it wins.</p>
            )}
          </div>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {message && (
          <p className="flex items-center gap-2 text-sm" role="status" data-testid="teams-check">
            <CheckCircle2 className="text-primary size-4" aria-hidden /> {message}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={busy}>
            {busy && <Loader2 className="size-4 animate-spin" aria-hidden />} Save and check
          </Button>
          <span className="text-sm" data-testid="teams-state">
            {v.enabled ? <Badge>On</Badge> : <Badge variant="outline">Off</Badge>}
          </span>
          {v.botAppId && v.hasSecret && (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => toggle(!v.enabled)}>
              {v.enabled ? "Turn Teams off" : "Turn Teams on"}
            </Button>
          )}
        </div>
        <p className="text-muted-foreground text-xs">
          IT Hub checks them by signing the bot in to Microsoft. While Teams is off, nothing is sent to Teams and the
          messaging endpoint turns everything away.
        </p>
      </form>
    </Section>
  );
}

function EndpointStep({ v }: { v: TeamsAdminView }) {
  return (
    <Section n={3} title="The messaging endpoint and Cloudflare">
      {v.messagingEndpoint ? (
        <p className="text-sm">
          Messaging endpoint, for the bot&apos;s registration:{" "}
          <CopyValue value={v.messagingEndpoint} label="messaging-endpoint" />
        </p>
      ) : (
        <p className="text-muted-foreground text-sm">The endpoint appears here once remote access is on.</p>
      )}
      <p className="text-sm">
        Teams can&apos;t sign in to Cloudflare Access, so these paths skip it. In the Cloudflare dashboard, add an
        Access application for each path on the internet address (<strong>Zero Trust</strong> → <strong>Access</strong>{" "}
        → <strong>Applications</strong> → <strong>Add an application</strong> → <strong>Self-hosted</strong>, the
        internet address with the path), with one policy whose action is <strong>Bypass</strong> and whose rule is{" "}
        <strong>Everyone</strong>:
      </p>
      <ul className="grid gap-1 pl-5 text-sm">
        {v.bypassPaths.map((p) => (
          <li key={p} className="list-disc">
            <CopyValue value={p} />{" "}
            <span className="text-muted-foreground text-xs">
              {p.startsWith("/api")
                ? "the bot: every request must carry Microsoft's token for IT Hub's bot"
                : p === "/teams/"
                  ? "the tab: only a Teams sign-in from your tenant gets in"
                  : "the app's compiled scripts and styles (no data)"}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function SignOnStep({ v }: { v: TeamsAdminView }) {
  return (
    <Section n={4} title="Teams sign-on for the tab">
      {v.signOn ? (
        <>
          <p className="text-sm">
            The tab signs people in with Teams, no prompt. <strong>Set it up for me</strong> on{" "}
            <Link href="/admin/microsoft" className="underline">
              Admin → Microsoft sign-in
            </Link>{" "}
            does this for you (run it again if you set Microsoft sign-in up before turning remote access on). Or, in the
            Microsoft Entra admin center, open IT Hub&apos;s sign-in app registration (
            <CopyValue value={v.signOn.clientId} />) and:
          </p>
          <ol className="grid list-decimal gap-1 pl-5 text-sm">
            <li>
              <strong>Expose an API</strong> → <strong>Application ID URI</strong> → set it to{" "}
              <CopyValue value={v.signOn.applicationIdUri} label="app-id-uri" />.
            </li>
            <li>
              <strong>Add a scope</strong> named <CopyValue value={TAB_SCOPE} />, who can consent:{" "}
              <strong>Admins and users</strong>.
            </li>
            <li>
              <strong>Add a client application</strong> for each of Teams&apos; apps, with that scope:{" "}
              {TEAMS_CLIENT_IDS.map((id) => (
                <CopyValue key={id} value={id} />
              ))}
              .
            </li>
          </ol>
        </>
      ) : (
        <p className="text-muted-foreground text-sm">
          The steps appear here once remote access and Microsoft sign-in are set up.
        </p>
      )}
      <p className="text-sm" data-testid="teams-tab-sign-in">
        {v.tabSignIn.lastError ? (
          <span className="text-danger">
            The last sign-in to the tab was refused ({formatDateTime(v.tabSignIn.lastError.at)}):{" "}
            {v.tabSignIn.lastError.error}.
          </span>
        ) : v.tabSignIn.lastSignInAt ? (
          <>Last sign-in to the tab: {formatDateTime(v.tabSignIn.lastSignInAt)}.</>
        ) : (
          <span className="text-muted-foreground">Nobody has opened the tab yet.</span>
        )}
      </p>
    </Section>
  );
}

function PackageStep({ v }: { v: TeamsAdminView }) {
  return (
    <Section n={5} title="Add the app to Teams">
      {v.packageBlocked ? (
        <p className="text-muted-foreground text-sm" data-testid="teams-package-blocked">
          {v.packageBlocked}
        </p>
      ) : (
        <Button asChild variant="outline" className="w-fit">
          <a href="/api/teams/package" download data-testid="teams-package">
            <Download className="size-4" aria-hidden /> Download the app package
          </a>
        </Button>
      )}
      <ol className="grid list-decimal gap-1 pl-5 text-sm">
        <li>
          In the <strong>Teams admin center</strong>, go to <strong>Teams apps</strong> → <strong>Manage apps</strong> →{" "}
          <strong>Upload new app</strong>, and upload the package. (Download it again after changing the internet
          address or the bot: its version goes up, so Teams takes it as an update.)
        </li>
        <li>
          So the bot can message everyone (approvals, updates to their tickets): <strong>Teams apps</strong> →{" "}
          <strong>Setup policies</strong> → <strong>Global (Org-wide default)</strong> → <strong>Installed apps</strong>{" "}
          → <strong>Add apps</strong>, and add it. Pin it under <strong>Pinned apps</strong> if you like. Without this,
          only people who open the app get Teams messages; everyone else keeps email.
        </li>
        <li>
          For the channels in step 6: in Teams, open the team → <strong>Manage team</strong> → <strong>Apps</strong> →{" "}
          <strong>Get more apps</strong> → <strong>Built for your org</strong>, and add it.
        </li>
      </ol>
    </Section>
  );
}

function ChannelsStep({ v }: { v: TeamsAdminView }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const label = (c: TeamsAdminView["channels"][number]) => `${c.team} › ${c.channel}`;

  async function save(el: HTMLFormElement) {
    const form = new FormData(el);
    setBusy(true);
    setError(undefined);
    setSaved(false);
    const r = await saveTeamsChannelsAction({
      itChannel: String(form.get("itChannel") ?? ""),
      announcementsChannel: String(form.get("announcementsChannel") ?? ""),
    });
    setBusy(false);
    if (!r.ok) return setError(errorOf(r));
    setSaved(true);
    router.refresh();
  }

  return (
    <Section n={6} title="Channels">
      {v.channels.length === 0 ? (
        <p className="text-muted-foreground text-sm" data-testid="teams-no-channels">
          No teams yet: add the app to a team (step 5) and its channels appear here.
        </p>
      ) : (
        <form
          method="post"
          aria-label="Teams channels"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save(e.currentTarget);
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="teams-it">IT channel</Label>
              <select id="teams-it" name="itChannel" defaultValue={v.itChannel} className={selectClass}>
                <option value="">None</option>
                {v.channels.map((c) => (
                  <option key={c.key} value={c.key}>
                    {label(c)}
                  </option>
                ))}
              </select>
              <p className="text-muted-foreground text-xs">A card for each new P1 or P2 incident, kept up to date.</p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="teams-announce">Announcements channel</Label>
              <select
                id="teams-announce"
                name="announcementsChannel"
                defaultValue={v.announcementsChannel}
                className={selectClass}
              >
                <option value="">None</option>
                {v.channels.map((c) => (
                  <option key={c.key} value={c.key}>
                    {label(c)}
                  </option>
                ))}
              </select>
              <p className="text-muted-foreground text-xs">The major-incident broadcast, for everyone.</p>
            </div>
          </div>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={busy}>
              Save
            </Button>
            {saved && (
              <span className="text-muted-foreground text-sm" role="status">
                Saved.
              </span>
            )}
          </div>
        </form>
      )}
    </Section>
  );
}

function StatusStep({ v }: { v: TeamsAdminView }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string }>();
  const s = v.status;

  async function test() {
    setBusy(true);
    setNote(undefined);
    const r = await sendTeamsTestAction({});
    setBusy(false);
    setNote(
      r.ok
        ? { ok: true, text: "Sent to the worker: look in your chat with the bot." }
        : { ok: false, text: errorOf(r) },
    );
  }

  return (
    <Section n={7} title="Status">
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[14rem_1fr]" data-testid="teams-status">
        <dt className="text-muted-foreground">People the bot can message</dt>
        <dd data-testid="teams-people">{s.people}</dd>
        <dt className="text-muted-foreground">Teams the app is in</dt>
        <dd data-testid="teams-teams">{s.teams}</dd>
        <dt className="text-muted-foreground">Last message from Teams</dt>
        <dd data-testid="teams-last-activity">{s.lastActivityAt ? formatDateTime(s.lastActivityAt) : "None yet"}</dd>
        <dt className="text-muted-foreground">Last sent to Teams</dt>
        <dd>{s.lastSendAt ? formatDateTime(s.lastSendAt) : "Nothing yet"}</dd>
      </dl>
      {s.lastSendError && (
        <p className="flex items-start gap-2 text-sm" data-testid="teams-send-error">
          <XCircle className="text-danger mt-0.5 size-4 shrink-0" aria-hidden />
          {s.lastSendError.error} ({formatDateTime(s.lastSendError.at)})
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" disabled={busy || !v.canTest} onClick={test}>
          Send me a test message
        </Button>
        {!v.canTest && (
          <span className="text-muted-foreground text-xs">
            {v.enabled ? "Open IT Hub's app in Teams (or say hi to the bot) first." : "Turn Teams on first."}
          </span>
        )}
        {note && (
          <span className={note.ok ? "text-sm" : "text-danger text-sm"} role="status" data-testid="teams-test-result">
            {note.text}
          </span>
        )}
      </div>
    </Section>
  );
}

/** Admin → Teams (PLAN.md §13.2): the seven steps. */
export function TeamsAdmin({ view }: { view: TeamsAdminView }) {
  return (
    <div className="grid gap-4">
      <Prerequisites v={view} />
      <BotStep v={view} />
      <EndpointStep v={view} />
      <SignOnStep v={view} />
      <PackageStep v={view} />
      <ChannelsStep v={view} />
      <StatusStep v={view} />
    </div>
  );
}
