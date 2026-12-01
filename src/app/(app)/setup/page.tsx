import { notFound, redirect } from "next/navigation";
import { SETUP_STEPS } from "@/features/admin/schemas";
import { getSetupState } from "@/features/admin/setup";
import { stepHref } from "@/features/admin/setup-steps";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

/** Picks up where the wizard was left: the welcome page first, then the first unanswered step. */
export default async function SetupIndex() {
  const actor = await requireActor();
  if (!can(actor, "admin.settings")) notFound();
  const { steps } = await getSetupState();
  if (Object.keys(steps).length === 0) redirect(stepHref("welcome"));
  redirect(stepHref(SETUP_STEPS.find((s) => !steps[s]) ?? "finish"));
}
