"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { resetAuthenticator } from "@/features/integrations/ad/sign-in";
import { serverAction } from "@/server/actions";

/** Admin → Users actions. */
export const resetAuthenticatorAction = serverAction(
  z.object({ userId: z.uuid() }),
  async (actor, { userId }) => {
    await resetAuthenticator(actor, userId);
    revalidatePath(`/admin/users/${userId}`);
  },
  { permission: "admin.resetAuthenticator" },
);
