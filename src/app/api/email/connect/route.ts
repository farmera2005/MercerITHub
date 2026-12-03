import { NextResponse, type NextRequest } from "next/server";
import {
  CONNECT_COOKIE,
  mailboxSignInBase,
  mailboxSignInElsewhere,
  startMailboxSignIn,
} from "@/features/tickets/email/connection";
import { can } from "@/server/authz";
import { AppError } from "@/server/errors";
import { getActor } from "@/server/session";
import { invalidateSiteSettings, loadSiteSettings } from "@/server/site";

export const dynamic = "force-dynamic";

/**
 * Admin → Email → Sign in to the mailbox (decision 42): sends the Admin to Microsoft's sign-in page,
 * with a short-lived encrypted cookie that ties the answer to this browser. It happens at one
 * address (mailboxSignInBase: remote access's while it's on), whose redirect URI Microsoft knows.
 */
export async function GET(req: NextRequest) {
  invalidateSiteSettings(); // fresh: remote access may have just been turned on or off
  const site = await loadSiteSettings();
  const base = mailboxSignInBase(site, req.headers) || req.nextUrl.origin;
  const actor = await getActor();
  // Sent here from another address (the office's, say) without being signed in here yet.
  if (!actor) return NextResponse.redirect(new URL("/sign-in", base));
  if (!can(actor, "admin.settings")) return new NextResponse("Not found", { status: 404 });
  const returnTo = req.nextUrl.searchParams.get("returnTo");
  // Microsoft sends the Admin back to that address, where this browser's cookie is: start there.
  const elsewhere = mailboxSignInElsewhere(site, req.headers);
  if (elsewhere) {
    const there = new URL("/api/email/connect", elsewhere);
    if (returnTo) there.searchParams.set("returnTo", returnTo);
    return NextResponse.redirect(there);
  }
  try {
    const { url, cookie } = await startMailboxSignIn(actor, { baseUrl: base, returnTo });
    const res = NextResponse.redirect(url);
    res.cookies.set(CONNECT_COOKIE, cookie, {
      httpOnly: true,
      sameSite: "lax",
      secure: base.startsWith("https:"),
      path: "/api/email/connect",
      maxAge: 15 * 60,
    });
    return res;
  } catch (err) {
    const message = err instanceof AppError ? err.message : "The sign-in couldn't start.";
    const back = new URL(returnTo === "/setup/email" ? "/setup/email" : "/admin/email", base);
    back.searchParams.set("signinError", message);
    return NextResponse.redirect(back);
  }
}
