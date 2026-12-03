import { z } from "zod";

/** Shared by the setup wizard, the Admin pages and their server actions. */

const optionalGuid = (what: string) =>
  z.union([z.literal(""), z.uuid(`Enter the ${what}: a GUID like 00000000-0000-0000-0000-000000000000.`)]);

/** Microsoft sign-in. An empty secret keeps the stored one; values the installer set can't change here. */
export const SaveEntraSettingsInput = z.object({
  tenantId: optionalGuid("Directory (tenant) ID"),
  clientId: optionalGuid("Application (client) ID"),
  clientSecret: z.string().trim().max(500).default(""),
  clearSecret: z.boolean().default(false),
});
export type SaveEntraSettingsInput = z.input<typeof SaveEntraSettingsInput>;

const blankToUndefined = (v: string | undefined) => (v ? v : undefined);

export const SiteInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1, "Give the site a name.").max(120),
  code: z.string().trim().max(20).optional().transform(blankToUndefined),
  divisionId: z
    .union([z.literal(""), z.uuid()])
    .optional()
    .transform(blankToUndefined),
  address: z.string().trim().max(300).optional().transform(blankToUndefined),
  /** The Entra "office location" values that put a person at this site (the name always counts). */
  officeLocationAliases: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
});
export type SiteInput = z.input<typeof SiteInput>;

export const SetSiteActiveInput = z.object({ siteId: z.uuid(), isActive: z.boolean() });

export const GeneralSettingsInput = z.object({
  maxUploadMb: z.number().int("Whole megabytes, please.").min(1).max(500),
  reviewIntervalMonths: z.number().int().min(1).max(60),
  staleDueSoonDays: z.number().int().min(1).max(365),
  breakglassEmails: z.array(z.email("Enter valid email addresses, one per line.")).max(20),
});
export type GeneralSettingsInput = z.input<typeof GeneralSettingsInput>;

/** Setup wizard steps that record an outcome. "welcome" and "finish" don't. */
export const SETUP_STEPS = [
  "address",
  "active-directory",
  "microsoft",
  "email",
  "ai",
  "sites",
  "settings",
  "bookstack",
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export const SetupStepInput = z.object({ step: z.enum(SETUP_STEPS), outcome: z.enum(["done", "skipped"]) });

export const FinishSetupInput = z.object({ disableBreakGlass: z.boolean().default(false) });

/** Address and HTTPS. Empty certificate fields keep the stored ones. */
export const SaveSiteInput = z.object({
  host: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^$|^(?:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?|\d{1,3}(?:\.\d{1,3}){3})$/,
      "Enter a host name like ithub.example.com (no https://, no path), or an IP address.",
    ),
  tls: z.enum(["none", "custom", "internal"]),
  certificate: z.string().trim().max(100_000).default(""),
  privateKey: z.string().trim().max(100_000).default(""),
});
export type SaveSiteInput = z.input<typeof SaveSiteInput>;

/** Where the break-glass admin may sign in from. */
export const BreakGlassAddressesInput = z.object({
  allowedCidrs: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[0-9a-fA-F:.]+(?:\/\d{1,3})?$/, "Enter addresses like 10.10.20.15 or 10.10.20.0/24."),
    )
    .min(1, "Give at least one address, or the break-glass account can't be used anywhere.")
    .max(50),
});

/** What an API token may do (Admin → API tokens). Each endpoint names the scope it needs. */
export const API_SCOPES = [
  { id: "docs:read", label: "Search the docs (as a requester sees them)" },
  { id: "tickets:read", label: "Read tickets and the catalog" },
  { id: "tickets:write", label: "Create and update tickets, reply, request catalog items" },
] as const;
export type ApiScope = (typeof API_SCOPES)[number]["id"];

export const CreateApiTokenInput = z.object({
  name: z.string().trim().min(2, "Name the token after what uses it (e.g. SolarWinds).").max(80),
  scopes: z.array(z.enum(API_SCOPES.map((s) => s.id) as [ApiScope, ...ApiScope[]])).min(1, "Pick at least one scope."),
  /** Days until it stops working; none: until revoked. */
  expiresInDays: z.number().int().min(1).max(3650).nullish(),
});
export type CreateApiTokenInput = z.input<typeof CreateApiTokenInput>;

/**
 * Remote access through a Cloudflare Tunnel (decision 44). An empty token keeps the stored one.
 * The team domain may be given as just its name ("mercerlandmark") or with https://.
 */
export const SaveTunnelInput = z.object({
  host: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .pipe(
      z
        .string()
        .regex(
          /^$|^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
          "Enter the public hostname, like ithub.example.com.",
        ),
    ),
  accessTeam: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .transform((v) => (v && !v.includes(".") ? `${v}.cloudflareaccess.com` : v))
    .pipe(
      z
        .string()
        .regex(
          /^$|^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/,
          "Enter the team domain, like yourteam.cloudflareaccess.com.",
        ),
    ),
  accessAud: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^$|^[a-f0-9]{64}$/, "Enter the Application Audience (AUD) tag: 64 letters and digits."),
  token: z.string().trim().max(10_000).default(""),
  linksUseInternet: z.boolean().default(true),
  enabled: z.boolean(),
});
export type SaveTunnelInput = z.input<typeof SaveTunnelInput>;
