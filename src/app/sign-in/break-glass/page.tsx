import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { breakGlassAllowedFor } from "@/server/breakglass-policy";
import { config } from "@/server/config";
import { clientIp } from "@/server/net";
import { BreakGlassForm } from "./form";

export const metadata: Metadata = { title: "Emergency access" };

/** Only rendered when break-glass is enabled and the visitor's IP is allowed; 404 otherwise. */
export default async function BreakGlassPage({ searchParams }: PageProps<"/sign-in/break-glass">) {
  if (!(await breakGlassAllowedFor(clientIp(await headers())))) notFound();
  const { username, first } = await searchParams;
  return (
    <AuthShell appName={config().APP_NAME} footer="Every emergency sign-in attempt is logged, and IT is alerted.">
      <BreakGlassForm username={typeof username === "string" ? username : undefined} firstVisit={first === "1"} />
    </AuthShell>
  );
}
