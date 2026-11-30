import { z } from "zod";
import { defineEndpoint } from "@/server/api";

export const SystemInfo = z
  .object({
    name: z.string(),
    version: z.string(),
    apiVersion: z.literal("v1"),
  })
  .meta({ id: "SystemInfo" });

export const endpoints = {
  systemInfo: defineEndpoint({
    method: "GET",
    path: "/api/v1/system/info",
    summary: "Application name and version",
    tags: ["System"],
    auth: "public",
    response: SystemInfo,
  }),
};
