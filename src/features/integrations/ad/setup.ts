import "server-only";
import { X509Certificate } from "node:crypto";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { BadRequestError } from "@/server/errors";
import { afterCommit, mutate, unchanged } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { writeSetting } from "@/server/settings";
import { setStoredSecret } from "@/server/stored-secrets";
import { AdError, withAd, type AdGroup } from "./client";
import { normalizeDn } from "./ldap-utils";
import { AdConnectionInput, AdRoleGroupsInput, AdSwitchInput, nameOfDn, usesPlainLdap } from "./schemas";
import { adActive, adConfigured, loadAdSettings, type AdSettings } from "./settings";
import { AD_SYNC_STATE } from "./sync";

/**
 * Admin → Active Directory and the setup wizard's step (decision 34): the connection, the
 * internal CA, a check, the role mapping and the switch.
 */

const ROLES = ["ADMIN", "AGENT", "KNOWLEDGE_MANAGER", "APPROVER"] as const;

/** The pasted CA certificate(s): each one's subject and expiry, or why they don't parse. */
export function describeCa(
  pem: string,
): { ok: true; certs: Array<{ subject: string; validTo: string }> } | { ok: false; error: string } {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  if (!blocks.length) return { ok: false, error: "Paste the certificate in PEM form (-----BEGIN CERTIFICATE----- …)." };
  try {
    return {
      ok: true,
      certs: blocks.map((b) => {
        const c = new X509Certificate(b);
        return { subject: c.subject.replace(/\n/g, ", "), validTo: new Date(c.validTo).toISOString() };
      }),
    };
  } catch {
    return { ok: false, error: "That isn't a certificate IT Hub can read. Export it as Base-64 (PEM)." };
  }
}

export async function getAdSetup() {
  const s = await loadAdSettings();
  const [last, people] = await Promise.all([
    db.systemState.findUnique({ where: { key: AD_SYNC_STATE } }),
    db.user.count({ where: { adObjectGuid: { not: null }, isActive: true } }),
  ]);
  return {
    enabled: s.enabled,
    active: adActive(s),
    configured: adConfigured(s),
    urls: s.urls,
    /** ldap:// (unencrypted), for testing (decision 35). */
    plainLdap: usesPlainLdap(s.urls),
    baseDn: s.baseDn,
    bindDn: s.bindDn,
    bindPasswordSet: !!s.bindPassword,
    bindPasswordFromServer: s.bindPasswordSource === "server",
    caCertificate: s.caCertificate,
    ca: s.caCertificate ? describeCa(s.caCertificate) : null,
    roleGroups: Object.fromEntries(
      ROLES.map((r) => [r, s.roleGroups[r].map((dn) => ({ dn, name: nameOfDn(dn) }))]),
    ) as Record<(typeof ROLES)[number], Array<{ dn: string; name: string }>>,
    lastSync: (last?.value as { at?: string; people?: { seen: number } } | null) ?? null,
    people,
  };
}
export type AdSetupView = Awaited<ReturnType<typeof getAdSetup>>;

export async function saveAdConnection(actor: Actor, raw: AdConnectionInput) {
  const input = AdConnectionInput.parse(raw);
  if (input.caCertificate) {
    const ca = describeCa(input.caCertificate);
    if (!ca.ok) throw new BadRequestError(ca.error);
  }
  const wasPlain = usesPlainLdap((await loadAdSettings()).urls);
  const plain = usesPlainLdap(input.urls);
  return mutate(actor, async (tx) => {
    let changed = false;
    changed = (await writeSetting(tx, actor, "ad.urls", input.urls)) || changed;
    if (plain !== wasPlain)
      await audit(tx, {
        action: plain ? "ad.plain_ldap.on" : "ad.plain_ldap.off",
        entityType: "setting",
        entityId: "ad.urls",
        summary: plain
          ? "Active Directory set to plain LDAP (unencrypted), for testing"
          : "Active Directory back to LDAPS",
      });
    changed = (await writeSetting(tx, actor, "ad.baseDn", input.baseDn)) || changed;
    changed = (await writeSetting(tx, actor, "ad.bindDn", input.bindDn)) || changed;
    changed = (await writeSetting(tx, actor, "ad.caCertificate", input.caCertificate)) || changed;
    if (input.bindPassword) {
      await setStoredSecret(tx, actor, "ad_bind_password", input.bindPassword);
      changed = true;
    }
    if (!changed) return unchanged();
    return { saved: true };
  });
}

export interface AdCheck {
  label: string;
  status: "ok" | "warn" | "fail";
  detail?: string;
}

/** Can IT Hub use AD as configured? Each line says what to fix. */
export async function checkAd(settings?: AdSettings): Promise<AdCheck[]> {
  const s = settings ?? (await loadAdSettings());
  const out: AdCheck[] = [];
  if (!adConfigured(s)) {
    return [
      {
        label: "The connection is filled in",
        status: "fail",
        detail: "Domain controller, base DN, service account and its password.",
      },
    ];
  }
  if (s.caCertificate) {
    const ca = describeCa(s.caCertificate);
    if (!ca.ok) out.push({ label: "The CA certificate", status: "fail", detail: ca.error });
    else
      for (const c of ca.certs) {
        const days = Math.round((Date.parse(c.validTo) - Date.now()) / 86_400_000);
        out.push({
          label: `CA certificate ${c.subject}`,
          status: days < 0 ? "fail" : days < 60 ? "warn" : "ok",
          detail: days < 0 ? "Expired." : `Valid for ${days} more days.`,
        });
      }
  }
  const plain = usesPlainLdap(s.urls);
  if (plain)
    out.push({
      label: "Plain LDAP: passwords cross the network unencrypted",
      status: "warn",
      detail: "For testing only. Switch to ldaps:// before people rely on network sign-in.",
    });
  try {
    await withAd(s, async (ad) => {
      out.push({
        label: `Connected to ${ad.url} over ${plain ? "plain LDAP" : "LDAPS"} as the service account`,
        status: "ok",
      });
      const people = await ad.listPeople();
      out.push({
        label: `Can read the directory: ${people.length} people with an email or UPN`,
        status: people.length ? "ok" : "fail",
        detail: people.length ? undefined : "Check the base DN, and that the service account may read people.",
      });
      for (const role of ROLES) {
        for (const dn of s.roleGroups[role]) {
          const g = await ad.getGroupByDn(dn);
          out.push({
            label: `${role.replace("_", " ").toLowerCase()} group "${nameOfDn(dn)}"`,
            status: g ? "ok" : "fail",
            detail: g ? undefined : "Not found in AD any more: pick it again.",
          });
        }
      }
      if (!s.roleGroups.ADMIN.length)
        out.push({
          label: "An AD group gives the Admin role",
          status: "fail",
          detail: "Map one before turning AD on, or nobody (but break-glass) can administer IT Hub.",
        });
    });
  } catch (err) {
    out.push({
      label: `Connected to a domain controller over ${plain ? "plain LDAP" : "LDAPS"}`,
      status: "fail",
      detail: err instanceof AdError ? err.message : (err as Error).message,
    });
  }
  return out;
}

export async function searchAdGroups(q: string): Promise<AdGroup[]> {
  const s = await loadAdSettings();
  if (!adConfigured(s) || q.trim().length < 2) return [];
  return withAd(s, (ad) => ad.searchGroups(q));
}

export async function saveRoleGroups(actor: Actor, raw: AdRoleGroupsInput) {
  const input = AdRoleGroupsInput.parse(raw);
  const dedupe = (list: string[]) => [...new Map(list.map((d) => [normalizeDn(d), d])).values()];
  return mutate(actor, async (tx) => {
    const changed = await writeSetting(tx, actor, "ad.roleGroups", {
      AGENT: dedupe(input.AGENT),
      KNOWLEDGE_MANAGER: dedupe(input.KNOWLEDGE_MANAGER),
      APPROVER: dedupe(input.APPROVER),
      ADMIN: dedupe(input.ADMIN),
    });
    if (!changed) return unchanged();
    // Roles follow at each person's next sign-in, and for everyone at the next sync (queued now).
    const s = await loadAdSettings();
    if (adActive(s)) afterCommit(() => enqueue("sync", "entraUsers", {}));
    return { saved: true };
  });
}

/** Turns AD sign-in (and the AD directory) on or off. On: only after the check passes. */
export async function setAdEnabled(actor: Actor, raw: { enabled: boolean }) {
  const input = AdSwitchInput.parse(raw);
  if (input.enabled) {
    const failed = (await checkAd()).filter((c) => c.status === "fail");
    if (failed.length) throw new BadRequestError(`Fix these first: ${failed.map((f) => f.label).join("; ")}.`);
  }
  return mutate(actor, async (tx) => {
    if (!(await writeSetting(tx, actor, "ad.enabled", input.enabled))) return unchanged();
    await audit(tx, {
      action: input.enabled ? "ad.on" : "ad.off",
      entityType: "setting",
      entityId: "ad.enabled",
      summary: input.enabled ? "Sign-in with Active Directory turned on" : "Sign-in with Active Directory turned off",
    });
    // The directory now comes from AD: sync it straight away.
    if (input.enabled) afterCommit(() => enqueue("sync", "entraUsers", {}));
    return { enabled: input.enabled };
  });
}

/**
 * `/api/health/deep`'s `ad`: the service account can bind, while AD sign-in is on. Degraded while
 * it's plain LDAP (decision 35), so monitoring keeps it from being forgotten.
 */
export async function adHealth(): Promise<{ status: "ok" | "degraded" | "down"; detail?: string }> {
  const s = await loadAdSettings();
  if (!adActive(s)) return { status: "ok", detail: "off" };
  try {
    return await withAd(s, async (ad) =>
      usesPlainLdap(s.urls)
        ? { status: "degraded" as const, detail: `${ad.url}: plain LDAP, unencrypted (testing only)` }
        : { status: "ok" as const, detail: ad.url },
    );
  } catch (err) {
    return { status: "down", detail: err instanceof Error ? err.message : String(err) };
  }
}
