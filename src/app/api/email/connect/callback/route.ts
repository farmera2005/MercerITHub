import { NextResponse, type NextRequest } from "next/server";
import { CONNECT_COOKIE, finishMailboxSignIn, returnToFrom } from "@/features/tickets/email/connection";
import { can } from "@/server/authz";
import { AppError } from "@/server/errors";
import { logger } from "@/server/logger";
import { getActor } from "@/server/session";
import { baseUrlFor } from "@/server/site";

export const dynamic = "force-dynamic";

/** Microsoft sends the Admin back here after signing in to the mailbox (decision 42). */
export async function GET(req: NextRequest) {
  const actor = await getActor();
  if (!actor || !can(actor, "admin.settings")) return new NextResponse("Not found", { status: 404 });
  const base = await baseUrlFor(req.headers);
  const cookie = req.cookies.get(CONNECT_COOKIE)?.value;
  const back = new URL(returnToFrom(cookie), base);
  const q = req.nextUrl.searchParams;
  try {
    const r = await finishMailboxSignIn(
      actor,
      {
        code: q.get("code"),
        state: q.get("state"),
        error: q.get("error"),
        errorDescription: q.get("error_description"),
      },
      cookie,
    );
    back.searchParams.set("signedIn", r.account);
  } catch (err) {
    if (!(err instanceof AppError)) logger.error({ err }, "mailbox sign-in failed");
    back.searchParams.set("signinError", err instanceof AppError ? err.message : "The sign-in failed. Try again.");
  }
  const res = NextResponse.redirect(back);
  res.cookies.delete({ name: CONNECT_COOKIE, path: "/api/email/connect" });
  return res;
}
