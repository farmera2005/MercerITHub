import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AlertCircle, Info } from "lucide-react";
import { AuthShell } from "@/components/auth/auth-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { config } from "@/server/config";
import { entraReady, loadEntraSettings } from "@/server/entra";
import { breakGlassAllowedFor } from "@/server/breakglass-policy";
import {
  appUrls,
  loadSiteSettings,
  microsoftSignInElsewhere,
  requestHost,
  requestOrigin,
  urlForHost,
} from "@/server/site";
import { getActor } from "@/server/session";
import { installClaimable } from "@/features/admin/first-run";
import { adActive, loadAdSettings } from "@/features/integrations/ad/settings";
import { MicrosoftSignInButton } from "./microsoft-button";
import { NetworkSignIn } from "./network-sign-in";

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
  const { error, with: start } = await searchParams;
  const errorCode = typeof error === "string" ? error : undefined;
  const c = config();
  const h = await headers();
  // Once the site has an address, sign-in only works there (cookies, the redirect URI and the
  // origin check use it) or at its internet address, e.g. not by IP address, or from another
  // computer during a trial.
  const urls = await appUrls();
  const url = urls?.[0];
  const here = urls ? urlForHost(urls, h) : undefined;
  const wrongAddress = !!urls && !!requestHost(h) && !here;
  const showBreakGlass = await breakGlassAllowedFor(h);
  // With remote access working, Microsoft sign-in happens at the internet address (decision 44).
  const microsoftElsewhere = microsoftSignInElsewhere(await loadSiteSettings(), h);
  // Network (AD) accounts are the main way in once AD is on (decision 34); Microsoft stays an option.
  const [adOn, entraOn] = await Promise.all([loadAdSettings().then(adActive), loadEntraSettings().then(entraReady)]);

  return (
    <AuthShell appName={c.APP_NAME}>
      <Card className="mx-auto max-w-sm shadow-lg">
        <CardHeader className="text-center">
          <CardTitle className="text-xl">Sign in</CardTitle>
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
          ) : adOn || entraOn ? (
            <>
              {adOn && <NetworkSignIn />}
              {adOn && entraOn && (
                <div className="text-muted-foreground flex items-center gap-3 text-xs">
                  <span className="bg-border h-px flex-1" />
                  or
                  <span className="bg-border h-px flex-1" />
                </div>
              )}
              {entraOn && (
                <MicrosoftSignInButton
                  appUrl={here ?? requestOrigin(h) ?? ""}
                  elsewhere={microsoftElsewhere}
                  autoStart={start === "microsoft" && !errorCode}
                />
              )}
            </>
          ) : (
            <Alert data-testid="entra-not-configured">
              <Info />
              <AlertTitle>Sign-in isn&apos;t set up yet</AlertTitle>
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
    </AuthShell>
  );
}
