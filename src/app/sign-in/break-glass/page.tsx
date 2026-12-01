import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { breakGlassAllowedFor } from "@/server/breakglass-policy";
import { clientIp } from "@/server/net";
import { BreakGlassForm } from "./form";

export const metadata: Metadata = { title: "Emergency access" };

/** Only rendered when break-glass is enabled and the visitor's IP is allowed; 404 otherwise. */
export default async function BreakGlassPage({ searchParams }: PageProps<"/sign-in/break-glass">) {
  if (!(await breakGlassAllowedFor(clientIp(await headers())))) notFound();
  const { username } = await searchParams;
  return (
    <main className="bg-muted/40 flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <ShieldAlert className="text-destructive size-8" aria-hidden />
          <CardTitle>Emergency access</CardTitle>
          <CardDescription>
            Break-glass admin sign-in, for when Entra ID is unavailable. Every attempt is logged and alerted.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <BreakGlassForm username={typeof username === "string" ? username : undefined} />
        </CardContent>
      </Card>
    </main>
  );
}
