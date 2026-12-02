import "server-only";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { expireCookie, setSessionCookie } from "better-auth/cookies";
import QRCode from "qrcode";
import { z } from "zod";
import { checkPassword, completeSecondFactor, LdapSignInError, startPending } from "@/features/integrations/ad/sign-in";
import { totpUri } from "@/features/integrations/ad/totp";
import { config } from "./config";
import { clientIp } from "./net";

/**
 * Better Auth endpoints for signing in with an AD account (decision 34):
 *   POST /api/auth/sign-in/ldap        { username, password } → signed in, or the second step
 *   POST /api/auth/sign-in/ldap/code   { code }               → signed in (authenticator, or enrolling one)
 * Between the two, a signed cookie names the pending step; there's no session until the code.
 */
const PENDING_COOKIE = "ldap_pending";

const fail = (err: unknown) => {
  if (err instanceof LdapSignInError) {
    const status =
      err.code === "unavailable"
        ? "SERVICE_UNAVAILABLE"
        : err.code === "throttled"
          ? "TOO_MANY_REQUESTS"
          : "UNAUTHORIZED";
    return new APIError(status, { message: err.message, code: err.code });
  }
  return err;
};

export function ldapSignIn(): BetterAuthPlugin {
  return {
    id: "ldap-sign-in",
    endpoints: {
      signInLdap: createAuthEndpoint(
        "/sign-in/ldap",
        {
          method: "POST",
          body: z.object({ username: z.string().max(256), password: z.string().max(1024) }),
        },
        async (ctx) => {
          const ip = ctx.request ? clientIp(ctx.request.headers) : undefined;
          try {
            const r = await checkPassword(ctx.body.username, ctx.body.password, { ip });
            const cookie = ctx.context.createAuthCookie(PENDING_COOKIE, { maxAge: 300 });
            if (r.kind === "signed_in") {
              const session = await ctx.context.internalAdapter.createSession(r.userId);
              const user = await ctx.context.internalAdapter.findUserById(r.userId);
              if (!session || !user) throw new APIError("INTERNAL_SERVER_ERROR", { message: "No session." });
              await setSessionCookie(ctx, { session, user });
              expireCookie(ctx, cookie);
              return ctx.json({ status: "signed_in" as const });
            }
            const id = await startPending(r);
            await ctx.setSignedCookie(cookie.name, id, ctx.context.secret, cookie.attributes);
            if (r.kind === "totp") return ctx.json({ status: "totp" as const });
            const uri = totpUri(config().APP_NAME, r.email, r.secret);
            return ctx.json({
              status: "enroll" as const,
              secret: r.secret,
              qrSvg: await QRCode.toString(uri, { type: "svg", margin: 1, width: 192, errorCorrectionLevel: "M" }),
            });
          } catch (err) {
            throw fail(err);
          }
        },
      ),
      verifyLdapCode: createAuthEndpoint(
        "/sign-in/ldap/code",
        { method: "POST", body: z.object({ code: z.string().max(20) }) },
        async (ctx) => {
          const cookie = ctx.context.createAuthCookie(PENDING_COOKIE, { maxAge: 300 });
          const id = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
          if (!id)
            throw new APIError("UNAUTHORIZED", { message: "That took too long. Sign in again.", code: "expired" });
          const ip = ctx.request ? clientIp(ctx.request.headers) : undefined;
          try {
            const r = await completeSecondFactor(id, ctx.body.code, { ip });
            const session = await ctx.context.internalAdapter.createSession(r.userId);
            const user = await ctx.context.internalAdapter.findUserById(r.userId);
            if (!session || !user) throw new APIError("INTERNAL_SERVER_ERROR", { message: "No session." });
            await setSessionCookie(ctx, { session, user });
            expireCookie(ctx, cookie);
            return ctx.json({ status: "signed_in" as const, enrolled: r.enrolled });
          } catch (err) {
            if (err instanceof LdapSignInError && err.code === "expired") expireCookie(ctx, cookie);
            throw fail(err);
          }
        },
      ),
    },
    rateLimit: [
      // Per address. Sites behind NAT share one, so it isn't tight; AD's lockout and IT Hub's
      // 5-failures-per-account limit stop guessing at one account.
      { pathMatcher: (path) => path === "/sign-in/ldap", window: 60, max: 120 },
      { pathMatcher: (path) => path.startsWith("/sign-in/ldap/"), window: 60, max: 30 },
    ],
  };
}
