"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  RegisterGroupInput,
  registerGroup,
  requestDirectorySync,
  SetGroupActiveInput,
  setGroupActive,
} from "@/features/admin/groups";
import { serverAction } from "@/server/actions";

export const registerGroupAction = serverAction(
  RegisterGroupInput,
  async (actor, input) => {
    const group = await registerGroup(actor, input);
    revalidatePath("/admin/groups");
    return { id: group.id };
  },
  { permission: "admin.groups" },
);

export const setGroupActiveAction = serverAction(
  SetGroupActiveInput,
  async (actor, input) => {
    await setGroupActive(actor, input);
    revalidatePath("/admin/groups");
  },
  { permission: "admin.groups" },
);

export const syncNowAction = serverAction(z.object({}), (actor) => requestDirectorySync(actor), {
  permission: "admin.groups",
});
