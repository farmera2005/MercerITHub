import { z } from "zod";

/** Inputs for Admin → Active Directory and the wizard step (decision 34); shared with the forms. */

const dn = z.string().trim().min(3, "Enter a distinguished name, e.g. DC=corp,DC=mercerlandmark,DC=com.").max(500);

/** A domain controller: ldaps://dc1.corp.example:636, or ldap://…:389 for testing (decision 35). */
export const DC_URL = /^ldaps?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;
export const isPlainLdap = (url: string) => /^ldap:\/\//i.test(url.trim());
/** Plain LDAP (unencrypted): passwords cross the network in the clear. For testing only. */
export const usesPlainLdap = (urls: readonly string[]) => urls.some(isPlainLdap);
/**
 * Every domain controller uses the same scheme: with a mix, a failed LDAPS connection would
 * quietly fall back to an unencrypted one.
 */
export const oneScheme = (urls: readonly string[]) => new Set(urls.map(isPlainLdap)).size <= 1;
export const ONE_SCHEME_MESSAGE =
  "Use ldaps:// for every domain controller, or ldap:// for every one (testing only), not a mix.";

export const AdConnectionInput = z
  .object({
    urls: z
      .array(
        z
          .string()
          .trim()
          .regex(DC_URL, "Enter domain controllers like ldaps://dc1.corp.example:636 (or ldap://…:389 for testing)."),
      )
      .min(1, "Enter at least one domain controller.")
      .max(5)
      .refine(oneScheme, ONE_SCHEME_MESSAGE),
    baseDn: dn,
    /** The service account: its DN (CN=svc-ithub,OU=…) or user@domain. */
    bindDn: z.string().trim().min(3, "Enter the service account.").max(500),
    /** Empty keeps the saved one. */
    bindPassword: z.string().max(500).default(""),
    /** The internal root CA (PEM). Not used with ldap://. */
    caCertificate: z.string().trim().max(50_000).default(""),
    /** Needed with ldap://: the Admin confirms passwords will cross the network unencrypted. */
    plainLdapAcknowledged: z.boolean().default(false),
  })
  .refine((v) => !usesPlainLdap(v.urls) || v.plainLdapAcknowledged, {
    path: ["plainLdapAcknowledged"],
    message: "Tick the box to confirm that, with ldap://, passwords cross the network unencrypted.",
  });
export type AdConnectionInput = z.input<typeof AdConnectionInput>;

export const AdRoleGroupsInput = z.object({
  AGENT: z.array(dn).max(20).default([]),
  KNOWLEDGE_MANAGER: z.array(dn).max(20).default([]),
  APPROVER: z.array(dn).max(20).default([]),
  ADMIN: z.array(dn).max(20).default([]),
});
export type AdRoleGroupsInput = z.input<typeof AdRoleGroupsInput>;

export const AdSwitchInput = z.object({ enabled: z.boolean() });

export const AdGroupSearchInput = z.object({ q: z.string().trim().min(2).max(100) });

/** "CN=IT Staff,OU=Groups,DC=corp" → "IT Staff". */
export const nameOfDn = (d: string) => /^\s*cn=([^,]+)/i.exec(d)?.[1]?.trim() ?? d;
