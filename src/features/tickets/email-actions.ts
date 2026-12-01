"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import { EmailSettingsInput, EmailSwitchInput } from "./schemas";
import { checkMailbox, saveEmailSettings, sendTestEmail, setEmailEnabled } from "./email/setup";

/** Server actions behind Admin → Email and the wizard's Email step (PLAN.md §10.3.8). */
const settings = { permission: "admin.settings" } as const;
const done = () => {
  revalidatePath("/admin/email");
  revalidatePath("/setup/email");
};

export const saveEmailSettingsAction = serverAction(
  EmailSettingsInput,
  async (actor, input) => {
    const r = await saveEmailSettings(actor, input);
    done();
    return r;
  },
  settings,
);

export const setEmailEnabledAction = serverAction(
  EmailSwitchInput,
  async (actor, input) => {
    const r = await setEmailEnabled(actor, input);
    done();
    return r;
  },
  settings,
);

export const checkMailboxAction = serverAction(z.object({}), () => checkMailbox(), settings);

export const sendTestEmailAction = serverAction(z.object({}), (actor) => sendTestEmail(actor), settings);
