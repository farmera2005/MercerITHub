"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import { createApiToken, revokeApiToken } from "./api-tokens";
import { CreateApiTokenInput } from "./schemas";

const tokens = { permission: "admin.apiTokens" } as const;

export const createApiTokenAction = serverAction(
  CreateApiTokenInput,
  async (actor, input) => {
    const r = await createApiToken(actor, input);
    revalidatePath("/admin/api-tokens");
    return r;
  },
  tokens,
);

export const revokeApiTokenAction = serverAction(
  z.object({ id: z.uuid() }),
  async (actor, { id }) => {
    await revokeApiToken(actor, id);
    revalidatePath("/admin/api-tokens");
  },
  tokens,
);
