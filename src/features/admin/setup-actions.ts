"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import { checkEntraSetup, latestMicrosoftSignIn, saveEntraSettings } from "./entra-setup";
import {
  BreakGlassAddressesInput,
  FinishSetupInput,
  GeneralSettingsInput,
  SaveEntraSettingsInput,
  SaveSiteInput,
  SetSiteActiveInput,
  SetupStepInput,
  SiteInput,
} from "./schemas";
import { finishSetup, recordSetupStep, saveBreakGlassAddresses, saveGeneralSettings } from "./setup";
import { checkHttps, saveSiteSettings, writeCaddyConfig } from "./site-setup";
import { saveSite, setSiteActive } from "./sites";

/** Server actions behind the setup wizard and the matching Admin pages. Admins only. */
const admin = { permission: "admin.settings" } as const;

export const saveEntraSettingsAction = serverAction(
  SaveEntraSettingsInput,
  async (actor, input) => {
    const view = await saveEntraSettings(actor, input);
    revalidatePath("/", "layout");
    return { ready: view.ready, hasSecret: view.hasSecret };
  },
  admin,
);

export const checkEntraSetupAction = serverAction(z.object({}), () => checkEntraSetup(), admin);

export const microsoftSignInSinceAction = serverAction(
  z.object({ since: z.iso.datetime() }),
  async (_actor, { since }) => {
    const user = await latestMicrosoftSignIn(new Date(since));
    return user ? { name: user.name, email: user.email, roles: user.roles, at: user.lastLoginAt?.toISOString() } : null;
  },
  admin,
);

export const saveSiteAction = serverAction(
  SiteInput,
  async (actor, input) => {
    const site = await saveSite(actor, input);
    revalidatePath("/admin/sites");
    revalidatePath("/setup/sites");
    return { id: site.id };
  },
  admin,
);

export const setSiteActiveAction = serverAction(
  SetSiteActiveInput,
  async (actor, input) => {
    await setSiteActive(actor, input);
    revalidatePath("/admin/sites");
    revalidatePath("/setup/sites");
  },
  admin,
);

export const saveGeneralSettingsAction = serverAction(
  GeneralSettingsInput,
  async (actor, input) => {
    await saveGeneralSettings(actor, input);
    revalidatePath("/admin/settings");
  },
  admin,
);

export const recordSetupStepAction = serverAction(
  SetupStepInput,
  (actor, input) => recordSetupStep(actor, input),
  admin,
);

export const finishSetupAction = serverAction(
  FinishSetupInput,
  async (actor, input) => {
    await finishSetup(actor, input);
    // With HTTPS on, plain HTTP by IP address now redirects to the address.
    await writeCaddyConfig();
  },
  admin,
);

export const saveSiteSettingsAction = serverAction(
  SaveSiteInput,
  async (actor, input) => {
    const view = await saveSiteSettings(actor, input);
    revalidatePath("/", "layout");
    return { url: view.url, tls: view.tls };
  },
  admin,
);

export const checkHttpsAction = serverAction(z.object({}), () => checkHttps(), admin);

export const saveBreakGlassAddressesAction = serverAction(
  BreakGlassAddressesInput,
  async (actor, input) => {
    await saveBreakGlassAddresses(actor, input);
    revalidatePath("/admin/settings");
  },
  admin,
);
