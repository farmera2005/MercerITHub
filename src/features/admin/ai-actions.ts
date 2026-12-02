"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AiKeysInput, AiSettingsInput, AiSwitchInput } from "@/features/ai/schemas";
import { checkAi, saveAiKeys, saveAiSettings, setAiEnabled } from "@/features/ai/setup";
import { serverAction } from "@/server/actions";

/** Admin → AI and the wizard's AI step (PLAN.md §12.2). */
const configure = { permission: "ai.configure" } as const;
const done = () => {
  revalidatePath("/admin/ai");
  revalidatePath("/setup/ai");
};

export const saveAiKeysAction = serverAction(
  AiKeysInput,
  async (actor, input) => {
    const r = await saveAiKeys(actor, input);
    done();
    return r;
  },
  configure,
);

export const saveAiSettingsAction = serverAction(
  AiSettingsInput,
  async (actor, input) => {
    const r = await saveAiSettings(actor, input);
    done();
    return r;
  },
  configure,
);

export const checkAiAction = serverAction(z.object({}), () => checkAi(), configure);

export const setAiEnabledAction = serverAction(
  AiSwitchInput,
  async (actor, input) => {
    const r = await setAiEnabled(actor, input);
    done();
    return r;
  },
  configure,
);
