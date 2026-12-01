import "server-only";
import { z } from "zod";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { db, type Tx } from "@/server/db";
import { afterCommit, mutate, unchanged } from "@/server/mutate";
import { getSetting, writeSetting } from "@/server/settings";
import {
  BreakGlassAddressesInput,
  FinishSetupInput,
  GeneralSettingsInput,
  SETUP_STEPS,
  SetupStepInput,
  type SetupStep,
} from "./schemas";

/** The first-run setup wizard's progress (system_state "setup"). */
const KEY = "setup";
const SetupState = z.object({
  completedAt: z.string().optional(),
  steps: z.partialRecord(z.enum(SETUP_STEPS), z.enum(["done", "skipped"])).default({}),
});
export type SetupState = z.infer<typeof SetupState>;

export async function getSetupState(client: Pick<Tx, "systemState"> = db): Promise<SetupState> {
  const row = await client.systemState.findUnique({ where: { key: KEY } });
  const parsed = SetupState.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : { steps: {} };
}

/** Admins are sent to the wizard until someone finishes it. */
export async function setupNeeded(actor: Actor): Promise<boolean> {
  if (!can(actor, "admin.settings")) return false;
  return !(await getSetupState()).completedAt;
}

async function writeState(tx: Tx, state: SetupState): Promise<void> {
  await tx.systemState.upsert({ where: { key: KEY }, create: { key: KEY, value: state }, update: { value: state } });
}

export async function recordSetupStep(actor: Actor, raw: { step: SetupStep; outcome: "done" | "skipped" }) {
  const input = SetupStepInput.parse(raw);
  await mutate(actor, async (tx) => {
    const state = await getSetupState(tx);
    if (state.steps[input.step] === input.outcome) return unchanged();
    await writeState(tx, { ...state, steps: { ...state.steps, [input.step]: input.outcome } });
    await audit(tx, {
      action: "setup.step",
      entityType: "setup",
      entityId: input.step,
      summary: `Setup step "${input.step}" ${input.outcome}`,
    });
  });
}

/**
 * Finishes the wizard. Optionally turns off the break-glass account(s) once Microsoft sign-in
 * works (decision 8 allows keeping one for emergencies); their sessions end with it.
 */
export async function finishSetup(actor: Actor, raw: { disableBreakGlass?: boolean }) {
  const input = FinishSetupInput.parse(raw);
  await mutate(actor, async (tx) => {
    const state = await getSetupState(tx);
    await writeState(tx, { ...state, completedAt: new Date().toISOString() });
    await audit(tx, { action: "setup.complete", entityType: "setup", summary: "Finished the setup wizard" });
    if (input.disableBreakGlass) {
      const accounts = await tx.user.findMany({ where: { kind: "BREAK_GLASS", isActive: true }, select: { id: true } });
      for (const a of accounts) {
        await tx.user.update({ where: { id: a.id }, data: { isActive: false } });
        await audit(tx, { action: "auth.breakglass.disable", entityType: "user", entityId: a.id });
      }
      // After the commit, so the current request still has its session while it finishes.
      afterCommit(() => db.session.deleteMany({ where: { userId: { in: accounts.map((a) => a.id) } } }));
    }
  });
}

/** Someone has signed in with Microsoft as an Admin, so break-glass is no longer the only way in. */
export async function microsoftAdminHasSignedIn(): Promise<boolean> {
  return (
    (await db.user.count({
      where: { kind: "ENTRA", isActive: true, roles: { has: "ADMIN" }, lastLoginAt: { not: null } },
    })) > 0
  );
}

export async function getGeneralSettings(): Promise<z.output<typeof GeneralSettingsInput>> {
  const [maxUploadMb, reviewIntervalMonths, staleDueSoonDays, breakglassEmails] = await Promise.all([
    getSetting("files.maxUploadMb"),
    getSetting("docs.reviewIntervalMonths"),
    getSetting("docs.staleDueSoonDays"),
    getSetting("alerts.breakglassEmails"),
  ]);
  return { maxUploadMb, reviewIntervalMonths, staleDueSoonDays, breakglassEmails };
}

export async function saveGeneralSettings(actor: Actor, raw: z.input<typeof GeneralSettingsInput>) {
  const input = GeneralSettingsInput.parse(raw);
  await mutate(actor, async (tx) => {
    let changed = false;
    changed = (await writeSetting(tx, actor, "files.maxUploadMb", input.maxUploadMb)) || changed;
    changed = (await writeSetting(tx, actor, "docs.reviewIntervalMonths", input.reviewIntervalMonths)) || changed;
    changed = (await writeSetting(tx, actor, "docs.staleDueSoonDays", input.staleDueSoonDays)) || changed;
    changed = (await writeSetting(tx, actor, "alerts.breakglassEmails", input.breakglassEmails)) || changed;
    if (!changed) unchanged();
  });
}

/** Where the break-glass admin may sign in from (decision 8). BREAKGLASS_ALLOWED_CIDRS in .env wins. */
export async function saveBreakGlassAddresses(actor: Actor, raw: z.input<typeof BreakGlassAddressesInput>) {
  const input = BreakGlassAddressesInput.parse(raw);
  await mutate(actor, async (tx) => {
    if (!(await writeSetting(tx, actor, "breakglass.allowedCidrs", input.allowedCidrs))) unchanged();
  });
}

export async function breakGlassAccounts() {
  return db.user.findMany({
    where: { kind: "BREAK_GLASS" },
    select: { id: true, username: true, isActive: true, lastLoginAt: true },
    orderBy: { createdAt: "asc" },
  });
}
