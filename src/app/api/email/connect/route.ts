import { NextResponse, type NextRequest } from "next/server";
import { CONNECT_COOKIE, startMailboxSignIn } from "@/features/tickets/email/connection";
import { can } from "@/server/authz";
import { AppError } from "@/server/errors";
import { getActor } from "@/server/session";
import { baseUrlFor } from "@/server/site";

export const dynamic = "force-dynamic";

/**
 * Admin → Email → Sign in to the mailbox (decision 42): sends the Admin to Microsoft's sign-in page,
 * with a short-lived encrypted cookie that ties the answer to this browser.
 */
export async function GET(req: NextRequest) {
  const actor = await getActor();
  if (!actor || !can(actor, "admin.settings")) return new NextResponse("Not found", { status: 404 });
  const base = await baseUrlFor(req.headers);
  const returnTo = req.nextUrl.searchParams.get("returnTo");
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
