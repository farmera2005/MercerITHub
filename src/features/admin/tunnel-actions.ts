"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import { SaveTunnelInput } from "./schemas";
import { checkTunnel, saveTunnelSettings, setTunnelEnabled } from "./tunnel";

/** Admin → Remote access (Cloudflare Tunnel, decision 44). Admins only. */
const admin = { permission: "admin.settings" } as const;

export const saveTunnelAction = serverAction(
  SaveTunnelInput,
  async (actor, input) => {
    const view = await saveTunnelSettings(actor, input);
    revalidatePath("/", "layout");
    return { enabled: view.enabled };
  },
  admin,
);

export const setTunnelEnabledAction = serverAction(
  z.object({ enabled: z.boolean() }),
  async (actor, { enabled }) => {
    const view = await setTunnelEnabled(actor, enabled);
    revalidatePath("/", "layout");
    return { enabled: view.enabled };
  },
  admin,
);

export const checkTunnelAction = serverAction(z.object({}), () => checkTunnel(), admin);
