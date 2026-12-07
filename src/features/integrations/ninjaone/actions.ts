"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import { SaveNinjaOneConnectionInput, SaveNinjaOneScopeInput, SetNinjaOnePullInput } from "./schemas";
import {
  checkNinjaOne,
  pullNinjaOneNow,
  saveNinjaOneConnection,
  saveNinjaOneScope,
  setNinjaOnePull,
  startNinjaOneImport,
} from "./service";

/** Admin → NinjaOne (decision 45). The settings are Admins'; starting an import needs admin.imports too. */
const admin = { permission: "admin.settings" } as const;
const PAGE = "/admin/ninjaone";

export const saveNinjaOneConnectionAction = serverAction(
  SaveNinjaOneConnectionInput,
  async (actor, input) => {
    const { check } = await saveNinjaOneConnection(actor, input);
    revalidatePath(PAGE);
    return check;
  },
  admin,
);

export const checkNinjaOneAction = serverAction(
  z.object({}),
  async (actor) => {
    const check = await checkNinjaOne(actor);
    revalidatePath(PAGE);
    return check;
  },
  admin,
);

export const saveNinjaOneScopeAction = serverAction(
  SaveNinjaOneScopeInput,
  async (actor, input) => {
    await saveNinjaOneScope(actor, input);
    revalidatePath(PAGE);
  },
  admin,
);

export const setNinjaOnePullAction = serverAction(
  SetNinjaOnePullInput,
  async (actor, input) => {
    const view = await setNinjaOnePull(actor, input);
    revalidatePath(PAGE);
    return { enabled: view.pull.enabled };
  },
  admin,
);

export const startNinjaOneImportAction = serverAction(
  z.object({}),
  async (actor) => {
    const job = await startNinjaOneImport(actor);
    revalidatePath(PAGE);
    revalidatePath("/admin/imports");
    return { id: job.id, url: `/admin/imports/${job.id}` };
  },
  { permission: "admin.imports" },
);

export const pullNinjaOneNowAction = serverAction(z.object({}), (actor) => pullNinjaOneNow(actor), admin);
