import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AlertCircle, BookOpen, Info } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { config, entraConfigured } from "@/server/config";
import { cidrList, clientIp, ipInList } from "@/server/net";
import { getActor } from "@/server/session";
import { MicrosoftSignInButton } from "./microsoft-button";

export const metadata: Metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  wrong_tenant: "That account isn't from the Mercer Landmark directory.",
  guest: "Guest accounts can't sign in to this app.",
  account_disabled: "Your account is disabled. Contact IT.",
  no_email: "Your account has no email address in Entra ID. Contact IT.",
  invalid_claims: "Microsoft returned an unexpected sign-in response. Try again or contact IT.",
  signup_disabled: "Sign-in isn't available for that account.",
};

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  if (await getActor()) redirect("/");
  const { error } = await searchParams;
  const errorCode = typeof error === "string" ? error : undefined;
  const c = config();
  const showBreakGlass =
    c.BREAKGLASS_ENABLED && ipInList(clientIp(await headers()), cidrList(c.BREAKGLASS_ALLOWED_CIDRS));

  return (
    <main className="bg-muted/40 flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="items-center text-center">
          <BookOpen className="text-primary mx-auto size-10" aria-hidden />
          <CardTitle className="text-xl">{c.APP_NAME}</CardTitle>
          <CardDescription>IT documentation and service desk</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {errorCode && (
            <Alert variant="destructive" data-testid="sign-in-error">
              <AlertCircle />
              <AlertTitle>Couldn&apos;t sign you in</AlertTitle>
              <AlertDescription>{ERRORS[errorCode] ?? "Sign-in failed. Try again or contact IT."}</AlertDescription>
            </Alert>
          )}
          {entraConfigured(c) ? (
            <MicrosoftSignInButton />
          ) : (
            <Alert data-testid="entra-not-configured">
              <Info />
              <AlertTitle>Microsoft sign-in isn&apos;t set up yet</AlertTitle>
              <AlertDescription>
                An administrator finishes it by running the installer again with the Entra app registration details.{" "}
                {showBreakGlass
                  ? "Until then, use emergency access below."
                  : "Until then, sign in with the break-glass account from an allowed admin workstation."}
              </AlertDescription>
            </Alert>
          )}
          {showBreakGlass && (
            <Link href="/sign-in/break-glass" className="text-muted-foreground text-center text-xs underline">
              Emergency access (break-glass)
            </Link>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
