import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AlertCircle, BookOpen, Info } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { config } from "@/server/config";
import { entraReady, loadEntraSettings } from "@/server/entra";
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
  const h = await headers();
  // Sign-in only works at the configured address (cookies, the redirect URI and the origin
  // check all use APP_URL), e.g. not by IP address or from another computer during a trial.
  const appUrl = new URL(c.APP_URL);
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").toLowerCase();
  const wrongAddress = host !== "" && host !== appUrl.host.toLowerCase();
  const showBreakGlass = c.BREAKGLASS_ENABLED && ipInList(clientIp(h), cidrList(c.BREAKGLASS_ALLOWED_CIDRS));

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
                  <a href={new URL("/sign-in", c.APP_URL).href} className="font-medium underline">
                    {c.APP_URL}
                  </a>
                  .
                </span>
              </AlertDescription>
            </Alert>
          ) : entraReady(await loadEntraSettings()) ? (
            <MicrosoftSignInButton appUrl={c.APP_URL} />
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
