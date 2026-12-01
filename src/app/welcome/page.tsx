import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { installClaimable } from "@/features/admin/first-run";
import { config } from "@/server/config";
import { ClaimForm } from "./claim-form";

export const metadata: Metadata = { title: "Welcome" };

/** A brand-new install: the first visitor creates the admin account (decision 25). */
export default async function WelcomePage() {
  if (!(await installClaimable())) redirect("/sign-in");
  const appName = config().APP_NAME;
  return (
    <AuthShell
      appName={appName}
      wide
      footer="Only the first visitor sees this page. It closes once an admin has signed in."
    >
      <ClaimForm appName={appName} />
    </AuthShell>
  );
}
