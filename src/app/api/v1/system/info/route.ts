import { endpoints } from "@/features/admin/endpoints";
import { handle } from "@/server/api";
import { config } from "@/server/config";

export const dynamic = "force-dynamic";

export const GET = handle(endpoints.systemInfo, async () => ({
  name: config().APP_NAME,
  version: process.env.APP_VERSION ?? "dev",
  apiVersion: "v1" as const,
}));
