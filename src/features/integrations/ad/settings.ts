import "server-only";
import { getSetting } from "@/server/settings";
import { resolveSecret, type SecretSource } from "@/server/stored-secrets";
import type { RoleGroups } from "./ldap-utils";

/** Admin → Active Directory (decision 34): where the domain controllers are, and how to read them. */
export interface AdSettings {
  enabled: boolean;
  urls: string[];
  baseDn: string;
  bindDn: string;
  bindPassword?: string;
  bindPasswordSource: SecretSource;
  caCertificate: string;
  roleGroups: RoleGroups;
}

export async function loadAdSettings(): Promise<AdSettings> {
  const [enabled, urls, baseDn, bindDn, caCertificate, roleGroups, secret] = await Promise.all([
    getSetting("ad.enabled"),
    getSetting("ad.urls"),
    getSetting("ad.baseDn"),
    getSetting("ad.bindDn"),
    getSetting("ad.caCertificate"),
    getSetting("ad.roleGroups"),
    resolveSecret("ad_bind_password"),
  ]);
  return {
    enabled,
    urls,
    baseDn,
    bindDn,
    bindPassword: secret.value,
    bindPasswordSource: secret.source,
    caCertificate,
    roleGroups,
  };
}

/** Everything needed to talk to AD is filled in (whether or not sign-in is switched on). */
export const adConfigured = (s: AdSettings) => s.urls.length > 0 && !!s.baseDn && !!s.bindDn && !!s.bindPassword;

/** AD is the way in and the directory (decision 34): configured and switched on. */
export const adActive = (s: AdSettings) => s.enabled && adConfigured(s);
