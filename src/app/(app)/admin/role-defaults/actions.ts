"use server";

import { revalidatePath } from "next/cache";
import { SetRoleDefaultInput, setRoleDefault } from "@/features/docs/permissions";
import { serverAction } from "@/server/actions";

export const setRoleDefaultAction = serverAction(
  SetRoleDefaultInput,
  async (actor, input) => {
    await setRoleDefault(actor, input);
    revalidatePath("/admin/role-defaults");
  },
  { permission: "admin.roleDefaults" },
);
