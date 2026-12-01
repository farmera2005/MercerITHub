import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BookOpen } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { installClaimable } from "@/features/admin/first-run";
import { config } from "@/server/config";
import { ClaimForm } from "./claim-form";

export const metadata: Metadata = { title: "Welcome" };

/** A brand-new install: the first visitor creates the admin account (decision 25). */
export default async function WelcomePage() {
  if (!(await installClaimable())) redirect("/sign-in");
  return (
    <main className="bg-muted/40 flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <BookOpen className="text-primary size-10" aria-hidden />
          <CardTitle className="text-xl">Welcome to {config().APP_NAME}</CardTitle>
          <CardDescription>
            Create the admin account to finish setting up. It&apos;s the emergency (break-glass) account: a password
            plus an authenticator app. Once Microsoft sign-in works, everyone signs in with that instead.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ClaimForm />
        </CardContent>
      </Card>
    </main>
  );
}
