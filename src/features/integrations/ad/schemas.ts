import { z } from "zod";

/** Inputs for Admin → Active Directory and the wizard step (decision 34); shared with the forms. */

const dn = z.string().trim().min(3, "Enter a distinguished name, e.g. DC=corp,DC=mercerlandmark,DC=com.").max(500);

export const AdConnectionInput = z.object({
  urls: z
    .array(
      z
        .string()
        .trim()
        .regex(/^ldaps:\/\/[a-z0-9.-]+(:\d{1,5})?$/i, "Enter domain controllers like ldaps://dc1.corp.example:636."),
    )
    .min(1, "Enter at least one domain controller.")
    .max(5),
  baseDn: dn,
  /** The service account: its DN (CN=svc-ithub,OU=…) or user@domain. */
  bindDn: z.string().trim().min(3, "Enter the service account.").max(500),
  /** Empty keeps the saved one. */
  bindPassword: z.string().max(500).default(""),
  /** The internal root CA (PEM). */
  caCertificate: z.string().trim().max(50_000).default(""),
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
