"use server";

import { revalidatePath } from "next/cache";
import { JobRef, removeJob, retryJob, RunScheduleInput, runScheduleNow } from "@/features/admin/jobs";
import { serverAction } from "@/server/actions";

export const retryJobAction = serverAction(
  JobRef,
  async (actor, input) => {
    await retryJob(actor, input);
    revalidatePath("/admin/jobs");
  },
  { permission: "admin.jobs" },
);

export const removeJobAction = serverAction(
  JobRef,
  async (actor, input) => {
    await removeJob(actor, input);
    revalidatePath("/admin/jobs");
  },
  { permission: "admin.jobs" },
);

export const runNowAction = serverAction(
  RunScheduleInput,
  async (actor, input) => {
    await runScheduleNow(actor, input);
    revalidatePath("/admin/jobs");
  },
  { permission: "admin.jobs" },
);
