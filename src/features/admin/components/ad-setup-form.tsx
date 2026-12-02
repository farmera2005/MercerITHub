"use client";

import { AlertTriangle, Check as CheckIcon, Plus, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FormError, SectionHeading, useAction } from "@/features/tickets/components/admin/ui";
import type { AdSetupView } from "@/features/integrations/ad/setup";
import { isPlainLdap, oneScheme, ONE_SCHEME_MESSAGE } from "@/features/integrations/ad/schemas";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  checkAdAction,
  saveAdConnectionAction,
  saveRoleGroupsAction,
  searchAdGroupsAction,
  setAdEnabledAction,
  syncAdNowAction,
} from "../ad-actions";

type CheckRow = { label: string; status: "ok" | "warn" | "fail"; detail?: string };
type Role = "ADMIN" | "AGENT" | "KNOWLEDGE_MANAGER" | "APPROVER";
const ROLE_LABELS: Record<Role, { name: string; hint: string }> = {
  ADMIN: { name: "Admin", hint: "Everything, including Admin. Needs an authenticator code on network sign-ins." },
  AGENT: { name: "Agent", hint: "Works tickets. Needs an authenticator code on network sign-ins." },
  KNOWLEDGE_MANAGER: { name: "Knowledge Manager", hint: "Edits and reviews docs. Needs an authenticator code." },
  APPROVER: { name: "Approver", hint: "Approves requests and changes. Password only." },
};

function Checks({ rows }: { rows: CheckRow[] }) {
  return (
    <ul className="grid gap-1.5 text-sm" data-testid="ad-checks">
      {rows.map((c, i) => (
        <li key={`${c.label}-${i}`} className="flex items-start gap-2" data-status={c.status}>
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
  );
}

/** Admin → Active Directory and the wizard step: one form, saved piece by piece. */
export function AdSetupForm({ view }: { view: AdSetupView }) {
  const save = useAction();
  const roles = useAction();
  const toggle = useAction();
  const [urls, setUrls] = useState(view.urls.join("\n"));
  const [baseDn, setBaseDn] = useState(view.baseDn);
  const [bindDn, setBindDn] = useState(view.bindDn);
  const [password, setPassword] = useState("");
  const [ca, setCa] = useState(view.caCertificate);
  const [plainOk, setPlainOk] = useState(view.plainLdap);
  const [checks, setChecks] = useState<CheckRow[]>();
  const [checking, setChecking] = useState(false);
  const [mapping, setMapping] = useState(view.roleGroups);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Array<{ dn: string; name: string; description: string | null }>>([]);
  const [searchError, setSearchError] = useState<string>();
  const [synced, setSynced] = useState(false);

  async function search() {
    setSearchError(undefined);
    const res = await searchAdGroupsAction({ q });
    if (!res.ok) return setSearchError(res.error);
    setResults(res.data);
    if (!res.data.length) setSearchError("No groups match.");
  }

  const add = (role: Role, g: { dn: string; name: string }) =>
    setMapping((m) =>
      m[role].some((x) => x.dn === g.dn) ? m : { ...m, [role]: [...m[role], { dn: g.dn, name: g.name }] },
    );
  const remove = (role: Role, dn: string) => setMapping((m) => ({ ...m, [role]: m[role].filter((x) => x.dn !== dn) }));
  const urlList = urls
    .split(/[\s,]+/)
    .map((u) => u.trim())
    .filter(Boolean);
  const plain = urlList.some(isPlainLdap);

  return (
    <div className="grid max-w-3xl gap-10">
      <section className="grid gap-2" aria-label="Status" data-testid="ad-status">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              "rounded px-2 py-0.5 text-xs font-medium",
              view.active ? "bg-primary text-primary-foreground" : "bg-muted",
            )}
          >
            Network sign-in is {view.active ? "on" : "off"}
          </span>
          {view.plainLdap && (
            <span
              className="border-warning/40 bg-warning-muted rounded border px-2 py-0.5 text-xs font-medium"
              data-testid="ad-plain"
            >
              Plain LDAP: unencrypted, for testing only
            </span>
          )}
          {view.lastSync && (
            <span className="text-muted-foreground text-sm">
              Last directory sync {formatDateTime(view.lastSync.at ?? null)}
              {view.lastSync.people && <> · {view.lastSync.people.seen} people</>}
            </span>
          )}
        </div>
        {view.active && (
          <p className="text-muted-foreground text-sm">
            People sign in with their network account; roles come from the groups below; people, managers and offices
            come from AD every night ({view.people} active people from AD).
          </p>
        )}
      </section>

      <form
        method="post"
        className="grid gap-4"
        aria-label="Connection"
        onSubmit={(e) => {
          e.preventDefault();
          void save.run(
            saveAdConnectionAction,
            {
              urls: urlList,
              baseDn,
              bindDn,
              bindPassword: password,
              caCertificate: ca,
              plainLdapAcknowledged: plain && plainOk,
            },
            () => setPassword(""),
          );
        }}
      >
        <SectionHeading title="Connection" />
        <Field
          id="ad-urls"
          label="Domain controllers"
          hint="One per line: ldaps://dc1.corp.mercerlandmark.com:636. Tried in order. For testing, ldap://…:389 also works, unencrypted."
        >
          <Textarea id="ad-urls" rows={2} value={urls} onChange={(e) => setUrls(e.target.value)} />
        </Field>
        {!oneScheme(urlList) && <p className="text-danger text-sm">{ONE_SCHEME_MESSAGE}</p>}
        {plain && (
          <div className="border-warning/40 bg-warning-muted grid gap-2 rounded-md border p-3 text-sm" role="note">
            <p className="flex items-start gap-2 font-medium">
              <AlertTriangle className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />
              Plain LDAP is unencrypted
            </p>
            <p className="text-muted-foreground">
              With ldap://, the service account&apos;s password, and the password of everyone who signs in with their
              network account, cross the network in the clear. Use it to test, then switch to ldaps://. Many domain
              controllers refuse it anyway (&ldquo;LDAP server signing requirements&rdquo;).
            </p>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5 size-4"
                checked={plainOk}
                onChange={(e) => setPlainOk(e.target.checked)}
                data-testid="ad-plain-ok"
              />
              <span>I understand; use plain LDAP for testing.</span>
            </label>
          </div>
        )}
        <Field
          id="ad-base"
          label="Base DN"
          hint="Where people and groups are searched, e.g. DC=corp,DC=mercerlandmark,DC=com."
        >
          <Input id="ad-base" value={baseDn} onChange={(e) => setBaseDn(e.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            id="ad-bind"
            label="Service account"
            hint="Its DN, or svc-ithub@corp.mercerlandmark.com. Read-only access is enough."
          >
            <Input id="ad-bind" value={bindDn} onChange={(e) => setBindDn(e.target.value)} autoComplete="off" />
          </Field>
          <Field
            id="ad-password"
            label="Service account password"
            hint={
              view.bindPasswordFromServer
                ? "Set on the server (a Docker secret); that one is used."
                : view.bindPasswordSet
                  ? "Saved. Leave empty to keep it."
                  : "Stored encrypted."
            }
          >
            <Input
              id="ad-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
        </div>
        <Field
          id="ad-ca"
          label="Internal root CA certificate"
          hint="The CA that issued the domain controllers' certificates, exported as Base-64 (PEM). Used only for this connection; not needed with ldap://."
        >
          <Textarea
            id="ad-ca"
            rows={4}
            className="font-mono text-xs"
            placeholder="-----BEGIN CERTIFICATE-----"
            value={ca}
            onChange={(e) => setCa(e.target.value)}
          />
        </Field>
        {view.ca?.ok && (
          <p className="text-muted-foreground text-xs">
            {view.ca.certs.map((c) => `${c.subject}, valid until ${formatDateTime(c.validTo)}`).join("; ")}
          </p>
        )}
        <FormError error={save.error} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={save.pending} data-testid="save-ad">
            {save.pending ? "Saving…" : "Save"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={checking || !view.configured}
            data-testid="check-ad"
            onClick={async () => {
              setChecking(true);
              const res = await checkAdAction({});
              setChecking(false);
              setChecks(res.ok ? res.data : [{ label: "The check ran", status: "fail", detail: res.error }]);
            }}
          >
            {checking ? "Checking…" : "Check the connection"}
          </Button>
        </div>
        {checks && <Checks rows={checks} />}
      </form>

      <section className="grid gap-4" aria-label="Roles">
        <SectionHeading title="Roles from AD groups" />
        <p className="text-muted-foreground text-sm">
          Members of these groups get the role, through nested groups too, whichever way they sign in. Everyone else is
          a Requester.
        </p>
        <div className="flex flex-wrap gap-2">
          <Input
            aria-label="Find a group"
            className="max-w-xs"
            placeholder="Find an AD group"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void search();
              }
            }}
          />
          <Button type="button" variant="outline" disabled={q.trim().length < 2 || !view.configured} onClick={search}>
            Search
          </Button>
        </div>
        {searchError && <p className="text-muted-foreground text-sm">{searchError}</p>}
        {results.length > 0 && (
          <ul className="grid gap-1 rounded-md border p-2 text-sm" data-testid="ad-group-results">
            {results.map((g) => (
              <li key={g.dn} className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{g.name}</span>
                <span className="text-muted-foreground truncate text-xs">{g.description}</span>
                <span className="ml-auto flex flex-wrap gap-1">
                  {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
                    <Button key={r} type="button" size="sm" variant="ghost" onClick={() => add(r, g)}>
                      <Plus aria-hidden /> {ROLE_LABELS[r].name}
                    </Button>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        )}
        <dl className="grid gap-3">
          {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
            <div key={r} className="grid gap-1" data-testid={`ad-role-${r}`}>
              <dt className="text-sm font-medium">
                {ROLE_LABELS[r].name}{" "}
                <span className="text-muted-foreground text-xs font-normal">{ROLE_LABELS[r].hint}</span>
              </dt>
              <dd className="flex flex-wrap gap-1.5">
                {mapping[r].length === 0 && <span className="text-muted-foreground text-xs">No group yet.</span>}
                {mapping[r].map((g) => (
                  <span
                    key={g.dn}
                    className="bg-muted flex items-center gap-1 rounded px-2 py-0.5 text-xs"
                    title={g.dn}
                  >
                    {g.name}
                    <button
                      type="button"
                      aria-label={`Remove ${g.name} from ${ROLE_LABELS[r].name}`}
                      onClick={() => remove(r, g.dn)}
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </dd>
            </div>
          ))}
        </dl>
        <FormError error={roles.error} />
        <div>
          <Button
            type="button"
            disabled={roles.pending}
            data-testid="save-ad-roles"
            onClick={() =>
              roles.run(saveRoleGroupsAction, {
                ADMIN: mapping.ADMIN.map((g) => g.dn),
                AGENT: mapping.AGENT.map((g) => g.dn),
                KNOWLEDGE_MANAGER: mapping.KNOWLEDGE_MANAGER.map((g) => g.dn),
                APPROVER: mapping.APPROVER.map((g) => g.dn),
              })
            }
          >
            {roles.pending ? "Saving…" : "Save the roles"}
          </Button>
        </div>
      </section>

      <section className="grid gap-3" aria-label="Turn network sign-in on">
        <SectionHeading title={view.active ? "Network sign-in is on" : "Turn network sign-in on"} />
        {view.active ? (
          <>
            <p className="text-sm">
              The sign-in page asks for the network account first; &ldquo;Sign in with Microsoft&rdquo; stays below it.
              Turning this off brings back Entra app roles and the Entra directory sync.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  const res = await syncAdNowAction({});
                  setSynced(res.ok);
                }}
              >
                Sync the directory now
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={toggle.pending}
                onClick={() => toggle.run(setAdEnabledAction, { enabled: false })}
              >
                Turn network sign-in off
              </Button>
            </div>
            {synced && <p className="text-primary text-sm">Sync queued; it takes a minute or two.</p>}
          </>
        ) : (
          <>
            <p className="text-sm">
              Once on, people sign in with their network account, roles come from the groups above (including for
              Microsoft sign-ins), and the directory comes from AD. The check must pass first, with a group for Admin.
            </p>
            <div>
              <Button
                type="button"
                disabled={toggle.pending || !view.configured}
                data-testid="ad-on"
                onClick={() => toggle.run(setAdEnabledAction, { enabled: true })}
              >
                {toggle.pending ? "Checking…" : "Turn network sign-in on"}
              </Button>
            </div>
          </>
        )}
        <FormError error={toggle.error} />
      </section>
    </div>
  );
}
