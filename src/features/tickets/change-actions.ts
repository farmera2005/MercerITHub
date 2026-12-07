"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import { riskQuestionnaire } from "@/server/settings";
import { BlackoutWindowInput, ChangeInput, ChangeSettingsInput, StandardTemplateInput } from "./schemas";
import {
  deleteBlackoutWindow,
  deleteStandardTemplate,
  saveBlackoutWindow,
  saveChangeSettings,
  saveRiskQuestions,
  saveStandardTemplate,
} from "./service/change-config";
import { saveChange } from "./service/changes";

/** Changes (PLAN.md §13.1 H–J): the change form and Admin → Changes. */

const refreshChanges = (key?: string) => {
  revalidatePath("/changes");
  revalidatePath("/tickets");
  if (key) revalidatePath(`/tickets/${key}`);
};
const refreshAdmin = () => {
  revalidatePath("/admin/changes");
  revalidatePath("/changes");
};
const configure = { permission: "changes.configure" } as const;
const ById = z.object({ id: z.uuid() });

export const saveChangeAction = serverAction(
  ChangeInput,
  async (actor, input) => {
    const r = await saveChange(actor, input);
    refreshChanges(r.key);
    return {
      key: r.key,
      url: r.url,
      created: r.created,
      conflicts: r.conflicts.map((c) => ({ ...c, start: c.start.toISOString(), end: c.end.toISOString() })),
    };
  },
  { permission: "tickets.work" },
);

export const saveChangeSettingsAction = serverAction(
  ChangeSettingsInput,
  async (actor, input) => {
    await saveChangeSettings(actor, input);
    refreshAdmin();
  },
  configure,
);

export const saveRiskQuestionsAction = serverAction(
  riskQuestionnaire,
  async (actor, input) => {
    await saveRiskQuestions(actor, input);
    refreshAdmin();
  },
  configure,
);

export const saveStandardTemplateAction = serverAction(
  StandardTemplateInput,
  async (actor, input) => {
    const r = await saveStandardTemplate(actor, input);
    refreshAdmin();
    return r;
  },
  configure,
);

export const deleteStandardTemplateAction = serverAction(
  ById,
  async (actor, { id }) => {
    await deleteStandardTemplate(actor, id);
    refreshAdmin();
  },
  configure,
);

export const saveBlackoutWindowAction = serverAction(
  BlackoutWindowInput,
  async (actor, input) => {
    const r = await saveBlackoutWindow(actor, input);
    refreshAdmin();
    return r;
  },
  configure,
);

export const deleteBlackoutWindowAction = serverAction(
  ById,
  async (actor, { id }) => {
    await deleteBlackoutWindow(actor, id);
    refreshAdmin();
  },
  configure,
);
