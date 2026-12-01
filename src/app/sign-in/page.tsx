import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AlertCircle, BookOpen, Info } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { config } from "@/server/config";
import { entraReady, loadEntraSettings } from "@/server/entra";
import { breakGlassAllowedFor } from "@/server/breakglass-policy";
import { clientIp } from "@/server/net";
import { appUrl, requestOrigin } from "@/server/site";
import { getActor } from "@/server/session";
import { installClaimable } from "@/features/admin/first-run";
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
  // A brand-new install: the first visitor creates the admin account (decision 25).
  if (await installClaimable()) redirect("/welcome");
  const { error } = await searchParams;
  const errorCode = typeof error === "string" ? error : undefined;
  const c = config();
  const h = await headers();
  // Once the site has an address, sign-in only works there (cookies, the redirect URI and the
  // origin check use it), e.g. not by IP address, or from another computer during a trial.
  const url = await appUrl();
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").toLowerCase();
  const wrongAddress = !!url && host !== "" && host !== new URL(url).host.toLowerCase();
  const showBreakGlass = await breakGlassAllowedFor(clientIp(h));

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
          {wrongAddress ? (
            <Alert data-testid="wrong-address">
              <Info />
              <AlertTitle>Open IT Hub at its own address</AlertTitle>
              <AlertDescription>
                <span>
                  Sign-in only works at{" "}
                  <a href={new URL("/sign-in", url).href} className="font-medium underline">
                    {url}
                  </a>
                  .
                </span>
              </AlertDescription>
            </Alert>
          ) : entraReady(await loadEntraSettings()) ? (
            <MicrosoftSignInButton appUrl={url ?? requestOrigin(h) ?? ""} />
          ) : (
            <Alert data-testid="entra-not-configured">
              <Info />
              <AlertTitle>Microsoft sign-in isn&apos;t set up yet</AlertTitle>
              <AlertDescription>
                An administrator finishes it in the setup wizard, after signing in with the break-glass account.{" "}
                {showBreakGlass
                  ? "Until then, use emergency access below."
                  : "Until then, sign in with the break-glass account from an allowed admin workstation."}
              </AlertDescription>
            </Alert>
          )}
          {showBreakGlass && !wrongAddress && (
            <Link href="/sign-in/break-glass" className="text-muted-foreground text-center text-xs underline">
              Emergency access (break-glass)
            </Link>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
