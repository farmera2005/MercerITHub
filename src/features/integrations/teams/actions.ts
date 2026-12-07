"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import { SaveTeamsBotInput, SaveTeamsChannelsInput, SetTeamsEnabledInput } from "./schemas";
import { queueTeamsTestMessage, saveTeamsBot, saveTeamsChannels, setTeamsEnabled } from "./service";

/** Admin → Teams (PLAN.md §13.2). */
const admins = { permission: "teams.configure" } as const;
const PAGE = "/admin/teams";

export const saveTeamsBotAction = serverAction(
  SaveTeamsBotInput,
  async (actor, input) => {
    const res = await saveTeamsBot(actor, input);
    revalidatePath(PAGE);
    return res;
  },
  admins,
);

export const setTeamsEnabledAction = serverAction(
  SetTeamsEnabledInput,
  async (actor, input) => {
    await setTeamsEnabled(actor, input);
    revalidatePath(PAGE);
  },
  admins,
);

export const saveTeamsChannelsAction = serverAction(
  SaveTeamsChannelsInput,
  async (actor, input) => {
    await saveTeamsChannels(actor, input);
    revalidatePath(PAGE);
  },
  admins,
);

export const sendTeamsTestAction = serverAction(
  z.object({}),
  async (actor) => {
    await queueTeamsTestMessage(actor);
  },
  admins,
);
