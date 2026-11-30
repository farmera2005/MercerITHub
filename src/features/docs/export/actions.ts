"use server";

import { serverAction } from "@/server/actions";
import { RequestExportInput, requestExport } from "./jobs";

export const requestExportAction = serverAction(RequestExportInput, async (actor, input) => {
  const job = await requestExport(actor, input);
  return { id: job.id, url: "/exports" };
});
