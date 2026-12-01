"use server";

import { revalidatePath } from "next/cache";
import { serverAction } from "@/server/actions";
import { MarkReadInput, NotificationPrefsInput } from "./schemas";
import { markRead, savePreferences } from "./service/notifications";

/** The notification center and settings (PLAN.md §10.3.9): every signed-in person, for themselves. */

export const markReadAction = serverAction(MarkReadInput, async (actor, input) => {
  const r = await markRead(actor, input);
  revalidatePath("/notifications");
  return r;
});

export const savePreferencesAction = serverAction(NotificationPrefsInput, async (actor, input) => {
  const r = await savePreferences(actor, input);
  revalidatePath("/notifications/settings");
  return r;
});
