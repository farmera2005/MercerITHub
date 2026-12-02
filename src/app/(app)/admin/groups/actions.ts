"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  RegisterAdGroupInput,
  registerAdGroup,
  RegisterGroupInput,
  registerGroup,
  requestDirectorySync,
  SetGroupActiveInput,
  setGroupActive,
} from "@/features/admin/groups";
import { searchAdGroups } from "@/features/integrations/ad/setup";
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

export const searchAdGroupsForRegisterAction = serverAction(
  z.object({ q: z.string().trim().min(2).max(100) }),
  async (_actor, { q }) =>
    (await searchAdGroups(q)).map((g) => ({ guid: g.guid, name: g.name, description: g.description })),
  { permission: "admin.groups" },
);

export const registerAdGroupAction = serverAction(
  RegisterAdGroupInput,
  async (actor, input) => {
    const group = await registerAdGroup(actor, input);
    revalidatePath("/admin/groups");
    return { id: group.id };
  },
  { permission: "admin.groups" },
);
