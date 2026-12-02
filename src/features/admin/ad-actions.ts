"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  AdConnectionInput,
  AdGroupSearchInput,
  AdRoleGroupsInput,
  AdSwitchInput,
} from "@/features/integrations/ad/schemas";
import {
  checkAd,
  saveAdConnection,
  saveRoleGroups,
  searchAdGroups,
  setAdEnabled,
} from "@/features/integrations/ad/setup";
import { serverAction } from "@/server/actions";
import { audit } from "@/server/audit";
import { afterCommit, mutate } from "@/server/mutate";
import { enqueue } from "@/server/queue";

/** Admin → Active Directory and the wizard step (decision 34). */
const settings = { permission: "admin.settings" } as const;
const done = () => {
  revalidatePath("/admin/active-directory");
  revalidatePath("/setup/active-directory");
  revalidatePath("/sign-in");
};

export const saveAdConnectionAction = serverAction(
  AdConnectionInput,
  async (actor, input) => {
    const r = await saveAdConnection(actor, input);
    done();
    return r;
  },
  settings,
);

export const checkAdAction = serverAction(z.object({}), () => checkAd(), settings);

export const searchAdGroupsAction = serverAction(
  AdGroupSearchInput,
  async (_actor, { q }) =>
    (await searchAdGroups(q)).map((g) => ({ guid: g.guid, dn: g.dn, name: g.name, description: g.description })),
  settings,
);

export const saveRoleGroupsAction = serverAction(
  AdRoleGroupsInput,
  async (actor, input) => {
    const r = await saveRoleGroups(actor, input);
    done();
    return r;
  },
  settings,
);

export const setAdEnabledAction = serverAction(
  AdSwitchInput,
  async (actor, input) => {
    const r = await setAdEnabled(actor, input);
    done();
    return r;
  },
  settings,
);

export const syncAdNowAction = serverAction(
  z.object({}),
  async (actor) => {
    await mutate(actor, async (tx) => {
      await audit(tx, { action: "ad.sync.requested", entityType: "system" });
      afterCommit(() => enqueue("sync", "entraUsers", {}));
    });
  },
  settings,
);
