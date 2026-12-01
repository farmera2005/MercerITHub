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
export const SETUP_STEPS = ["microsoft", "sites", "settings", "bookstack"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export const SetupStepInput = z.object({ step: z.enum(SETUP_STEPS), outcome: z.enum(["done", "skipped"]) });

export const FinishSetupInput = z.object({ disableBreakGlass: z.boolean().default(false) });
