import "server-only";
import { z } from "zod";
import type { Actor } from "./actor";
import { audit } from "./audit";
import { db, type Tx } from "./db";
import { afterCommit, mutate, unchanged } from "./mutate";

const optionalGuid = z.union([
  z.literal(""),
  z.uuid({ message: "Enter an ID like 00000000-0000-0000-0000-000000000000." }),
]);

/**
 * Admin-editable settings. Every key has a zod schema and a default; values live in the
 * `settings` table. Never put secrets here: they go to stored-secrets.ts (or Docker secrets).
 */
const hostname = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^(?:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?|\d{1,3}(?:\.\d{1,3}){3})$/,
    "Enter a host name like ithub.example.com (no https://, no path), or an IP address.",
  );
const cidr = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F:.]+(?:\/\d{1,3})?$/, "Enter addresses like 10.10.20.15 or 10.10.20.0/24.");

export const settingDefinitions = {
  // The site's address and HTTPS (server/site.ts; APP_URL in .env wins). Caddy follows these.
  "site.host": { schema: z.union([z.literal(""), hostname]), default: "" },
  "site.tls": { schema: z.enum(["none", "custom", "internal"]), default: "none" as const },
  // Where the break-glass admin may sign in from (decision 8; BREAKGLASS_ALLOWED_CIDRS wins).
  "breakglass.allowedCidrs": { schema: z.array(cidr).max(50), default: [] as string[] },
  // Microsoft sign-in, when the installer didn't set them (.env wins; see server/entra.ts).
  "entra.tenantId": { schema: optionalGuid, default: "" },
  "entra.clientId": { schema: optionalGuid, default: "" },
  "files.maxUploadMb": { schema: z.number().int().min(1).max(500), default: 50 },
  "docs.reviewIntervalMonths": { schema: z.number().int().min(1).max(60), default: 12 },
  "docs.staleDueSoonDays": { schema: z.number().int().min(1).max(365), default: 30 },
  "alerts.breakglassEmails": { schema: z.array(z.email()).max(20), default: [] as string[] },
  // Service desk (PLAN.md §10)
  "tickets.resolutionCodes": {
    schema: z.array(z.string().trim().min(1).max(60)).min(1).max(30),
    default: [
      "Fixed",
      "Workaround",
      "Advice given",
      "Configuration change",
      "Hardware replaced",
      "Duplicate",
      "Can't reproduce",
      "No response",
      "Fixed by vendor",
      "Withdrawn",
    ] as string[],
  },
  /** Resolved (or fulfilled) tickets close after this many business days without a reply. */
  "tickets.autoCloseBusinessDays": { schema: z.number().int().min(1).max(30), default: 3 },
  // Sign-in with Active Directory over LDAPS (decision 34; plain LDAP for testing, decision 35).
  /** Off until a check passes; then AD is the main way to sign in, and the directory comes from AD. */
  "ad.enabled": { schema: z.boolean(), default: false },
  /** Domain controllers, tried in order: ldaps://dc1.corp.example:636 (ldap://, unencrypted, for testing). */
  "ad.urls": {
    schema: z
      .array(
        z
          .string()
          .trim()
          .regex(/^ldaps?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i, "Enter addresses like ldaps://dc1.corp.example:636."),
      )
      .max(5)
      .refine((urls) => new Set(urls.map((u) => /^ldap:\/\//i.test(u))).size <= 1, "Use one scheme for every address."),
    default: [] as string[],
  },
  "ad.baseDn": { schema: z.string().trim().max(500), default: "" },
  /** The service account that reads the directory (DN or user@domain); its password is a stored secret. */
  "ad.bindDn": { schema: z.string().trim().max(500), default: "" },
  /** The internal root CA certificate(s) that signed the domain controllers' LDAPS certificates (PEM). */
  "ad.caCertificate": { schema: z.string().trim().max(50_000), default: "" },
  /** AD groups (their DNs) whose members get each role, nested groups included. */
  "ad.roleGroups": {
    schema: z.object({
      AGENT: z.array(z.string().max(500)).max(20).default([]),
      KNOWLEDGE_MANAGER: z.array(z.string().max(500)).max(20).default([]),
      APPROVER: z.array(z.string().max(500)).max(20).default([]),
      ADMIN: z.array(z.string().max(500)).max(20).default([]),
    }),
    default: { AGENT: [], KNOWLEDGE_MANAGER: [], APPROVER: [], ADMIN: [] } as Record<
      "AGENT" | "KNOWLEDGE_MANAGER" | "APPROVER" | "ADMIN",
      string[]
    >,
  },
  // The help desk mailbox (PLAN.md §10.2 "Email intake", decision 28). Admin → Email.
  "email.mailbox": { schema: z.union([z.literal(""), z.email().toLowerCase()]), default: "" },
  /** Senders in these domains who aren't in IT Hub yet are looked up in the directory and added. */
  "email.companyDomains": {
    schema: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, "Enter domains like mercerlandmark.com."),
      )
      .max(20),
    default: [] as string[],
  },
  /** Off until an Admin switches over from NinjaOne (proposal B): read the mailbox and send from it. */
  "email.enabled": { schema: z.boolean(), default: false },
} as const;

export type SettingKey = keyof typeof settingDefinitions;
export type SettingValue<K extends SettingKey> = z.output<(typeof settingDefinitions)[K]["schema"]>;

const TTL_MS = 30_000;
const cache = new Map<string, { value: unknown; at: number }>();

export async function getSetting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as SettingValue<K>;
  const def = settingDefinitions[key];
  const row = await db.setting.findUnique({ where: { key } });
  const parsed = row ? def.schema.safeParse(row.value) : undefined;
  const value = (parsed?.success ? parsed.data : def.default) as SettingValue<K>;
  cache.set(key, { value, at: Date.now() });
  return value;
}

export async function setSetting<K extends SettingKey>(actor: Actor, key: K, value: SettingValue<K>): Promise<void> {
  await mutate(actor, async (tx) => {
    if (!(await writeSetting(tx, actor, key, value))) unchanged();
  });
}

/**
 * Writes one setting inside the caller's mutate() (so several settings, or a setting and a
 * stored secret, save together). Audited when the value changes; otherwise nothing is written.
 */
export async function writeSetting<K extends SettingKey>(
  tx: Tx,
  actor: Actor,
  key: K,
  value: SettingValue<K>,
): Promise<boolean> {
  const def = settingDefinitions[key];
  const parsed = def.schema.parse(value);
  const before = await tx.setting.findUnique({ where: { key } });
  const previous = before?.value ?? def.default;
  if (JSON.stringify(previous) === JSON.stringify(parsed)) return false;
  await tx.setting.upsert({
    where: { key },
    create: { key, value: parsed, updatedById: actor.userId },
    update: { value: parsed, updatedById: actor.userId },
  });
  await audit(tx, { action: "setting.update", entityType: "setting", entityId: key, before: previous, after: parsed });
  afterCommit(() => cache.delete(key));
  cache.delete(key);
  return true;
}

export function clearSettingsCache(): void {
  cache.clear();
}
