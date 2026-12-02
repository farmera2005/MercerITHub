"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import { signOutMailbox } from "./email/connection";
import { checkMailbox, saveEmailConnection, saveEmailSettings, sendTestEmail, setEmailEnabled } from "./email/setup";
import { EmailConnectionInput, EmailSettingsInput, EmailSwitchInput } from "./schemas";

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

/** How IT Hub reaches the mailbox (decision 42), with the mail server's details for IMAP/SMTP. */
export const saveEmailConnectionAction = serverAction(
  EmailConnectionInput,
  async (actor, input) => {
    const r = await saveEmailConnection(actor, input);
    done();
    return r;
  },
  settings,
);

/** Forgets the Microsoft sign-in for the mailbox. */
export const signOutMailboxAction = serverAction(
  z.object({}),
  async (actor) => {
    await signOutMailbox(actor);
    done();
  },
  settings,
);
