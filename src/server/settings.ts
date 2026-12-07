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
/** A DNS name with at least one dot (an internet address can't be an IP address). */
const dnsName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
    "Enter a host name like ithub.example.com (no https://, no path).",
  );
/**
 * A NinjaOne instance: an https:// origin, or plain http on this machine for the development
 * stand-in (docker/dev/ninjaone).
 */
export const ninjaOneUrl = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^(?:https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}|http:\/\/(?:localhost|127\.0\.0\.1))(?::\d{1,5})?$/,
    "Enter the address you sign in to NinjaOne at, like https://app.ninjarmm.com.",
  );
const cidr = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F:.]+(?:\/\d{1,3})?$/, "Enter addresses like 10.10.20.15 or 10.10.20.0/24.");

export const settingDefinitions = {
  // The site's address and HTTPS (server/site.ts; APP_URL in .env wins). Caddy follows these.
  "site.host": { schema: z.union([z.literal(""), hostname]), default: "" },
  "site.tls": { schema: z.enum(["none", "custom", "internal"]), default: "none" as const },
  // Remote access through a Cloudflare Tunnel (decision 44; the tunnel token is a stored secret).
  // The internet address may equal site.host or be a second name. Cloudflare Access, which makes
  // people sign in first, is set up in the Cloudflare dashboard only.
  "tunnel.enabled": { schema: z.boolean(), default: false },
  "tunnel.host": { schema: z.union([z.literal(""), dnsName]), default: "" },
  /** Links in emails and notifications use the internet address, which works from anywhere. */
  "tunnel.linksUseInternet": { schema: z.boolean(), default: true },
  // NinjaOne tickets (decision 45, Admin → NinjaOne). The client secret is a stored secret.
  /** The NinjaOne instance's address, e.g. https://app.ninjarmm.com ("" until set). */
  "ninjaone.url": { schema: z.union([z.literal(""), ninjaOneUrl]), default: "" },
  /** The client ID of the API Services (machine-to-machine) app. */
  "ninjaone.clientId": { schema: z.string().trim().max(200), default: "" },
  /** The NinjaOne board whose tickets come over (0 until one is chosen). */
  "ninjaone.boardId": { schema: z.number().int().min(0), default: 0 },
  /** Only tickets created on or after this day; "" brings everything. */
  "ninjaone.since": { schema: z.union([z.literal(""), z.iso.date()]), default: "" },
  /** Keep pulling new and changed tickets, every so many minutes, until the switch-over. */
  "ninjaone.pull.enabled": { schema: z.boolean(), default: false },
  "ninjaone.pull.minutes": { schema: z.number().int().min(5).max(60), default: 5 },
  // Where the break-glass admin may sign in from (decision 8; BREAKGLASS_ALLOWED_CIDRS wins).
  "breakglass.allowedCidrs": { schema: z.array(cidr).max(50), default: [] as string[] },
  // Microsoft sign-in, when the installer didn't set them (.env wins; see server/entra.ts).
  "entra.tenantId": { schema: optionalGuid, default: "" },
  "entra.clientId": { schema: optionalGuid, default: "" },
  /** The client secret IT Hub created in the automatic setup (decision 43): its id, to remove it when replaced. */
  "entra.secretKeyId": { schema: z.string().max(64), default: "" },
  /** When that secret expires (ISO date), shown in Admin → Microsoft sign-in. */
  "entra.secretExpiresAt": { schema: z.string().max(40), default: "" },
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
  /**
   * How IT Hub reaches the mailbox (decision 42): "signin", an Admin signs in to Microsoft as the
   * mailbox (or someone with Full Access to it); "app", the app registration with Exchange's RBAC
   * for Applications (Phase 2's way; installs that set it up keep it); "imap", a mail server
   * outside Microsoft 365 with a username and password.
   */
  "email.connection": { schema: z.enum(["signin", "app", "imap"]), default: "signin" as "signin" | "app" | "imap" },
  /**
   * The Microsoft account signed in for the mailbox ("signin"; empty when none). Its refresh token
   * is the email_refresh_token stored secret.
   */
  "email.signin": {
    schema: z.object({ account: z.string(), connectedAt: z.string(), byUserId: z.string().nullable() }),
    default: { account: "", connectedAt: "", byUserId: null } as {
      account: string;
      connectedAt: string;
      byUserId: string | null;
    },
  },
  /** The mail server for "imap" (the password is the email_password stored secret). */
  "email.imap": {
    schema: z.object({
      host: z.string().trim().max(255),
      port: z.number().int().min(1).max(65535),
      /** "tls" from the start (993), "starttls" (143), "none" for a test server only. */
      security: z.enum(["tls", "starttls", "none"]),
      username: z.string().trim().max(320),
    }),
    default: { host: "", port: 993, security: "tls", username: "" } as {
      host: string;
      port: number;
      security: "tls" | "starttls" | "none";
      username: string;
    },
  },
  /** Sending for "imap". An empty username means the IMAP login (and password) is used. */
  "email.smtp": {
    schema: z.object({
      host: z.string().trim().max(255),
      port: z.number().int().min(1).max(65535),
      security: z.enum(["tls", "starttls", "none"]),
      username: z.string().trim().max(320),
    }),
    default: { host: "", port: 587, security: "starttls", username: "" } as {
      host: string;
      port: number;
      security: "tls" | "starttls" | "none";
      username: string;
    },
  },
  // The AI layer (PLAN.md §12). Admin → AI.
  /** Off until the check passes (proposal A); nothing reaches Anthropic or Voyage before. */
  "ai.enabled": { schema: z.boolean(), default: false },
  /** One switch per feature, under the master switch. */
  "ai.features": {
    schema: z.object({
      ask: z.boolean().default(true),
      triage: z.boolean().default(true),
      duplicates: z.boolean().default(true),
      summaries: z.boolean().default(true),
      ticketPanel: z.boolean().default(true),
      kbDrafts: z.boolean().default(true),
      digest: z.boolean().default(true),
    }),
    default: {
      ask: true,
      triage: true,
      duplicates: true,
      summaries: true,
      ticketPanel: true,
      kbDrafts: true,
      digest: true,
    },
  },
  /** Models (proposal B): answers and drafts; triage and summaries; embeddings. */
  "ai.models": {
    schema: z.object({
      answer: z.string().trim().min(1).max(100),
      fast: z.string().trim().min(1).max(100),
      embedding: z.string().trim().min(1).max(100),
    }),
    default: { answer: "claude-sonnet-5-5", fast: "claude-haiku-5-5", embedding: "voyage-3.5" },
  },
  /**
   * USD per million tokens, per model, for the cost log and the budget (proposal I). Check them
   * against the providers' price lists; a model without a price is logged at $0.
   */
  "ai.prices": {
    schema: z.record(
      z.string().max(100),
      z.object({
        input: z.number().min(0).max(1000),
        output: z.number().min(0).max(1000),
        cacheRead: z.number().min(0).max(1000).default(0),
        cacheWrite: z.number().min(0).max(1000).default(0),
      }),
    ),
    default: {
      "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
      "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
      "voyage-3.5": { input: 0.06, output: 0, cacheRead: 0, cacheWrite: 0 },
    } as Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>,
  },
  /** Monthly cap in USD (decision 38): an alert at 80%, Claude calls stop at 100%. */
  "ai.budgetUsd": { schema: z.number().min(1).max(100_000), default: 500 },
  /** Triage may set the category by itself at or above this confidence (spec); off at first (decision 40). */
  "ai.autoApplyCategory": { schema: z.boolean(), default: false },
  "ai.autoApplyThreshold": { schema: z.number().min(0.5).max(1), default: 0.9 },
} as const;

export type SettingKey = keyof typeof settingDefinitions;
export type SettingValue<K extends SettingKey> = z.output<(typeof settingDefinitions)[K]["schema"]>;

const TTL_MS = 30_000;
const cache = new Map<string, { value: unknown; at: number }>();

/**
 * Like getSetting, but from the database every time: for a page showing a value that a route
 * handler may have just changed (route handlers and pages can hold separate copies of the cache).
 */
export async function getSettingFresh<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  cache.delete(key);
  return getSetting(key);
}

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
