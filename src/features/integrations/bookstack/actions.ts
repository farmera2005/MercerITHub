"use server";

import { revalidatePath } from "next/cache";
import { serverAction } from "@/server/actions";
import { StartBookStackImportInput, startBookStackImport } from "./jobs";

export const startBookStackImportAction = serverAction(
  StartBookStackImportInput,
  async (actor, input) => {
    const job = await startBookStackImport(actor, input);
    revalidatePath("/admin/imports");
    return { id: job.id, url: `/admin/imports/${job.id}` };
  },
  { permission: "admin.imports" },
);
