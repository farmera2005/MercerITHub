"use server";

import { revalidatePath } from "next/cache";
import { serverAction } from "@/server/actions";
import { SetOverridesInput, setOverrides } from "./permissions";

export const setOverridesAction = serverAction(SetOverridesInput, async (actor, input) => {
  await setOverrides(actor, input);
  revalidatePath("/", "layout");
});
