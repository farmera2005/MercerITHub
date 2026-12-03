import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { GraphError, graphHttp, type GraphTokenSource } from "@/features/integrations/entra/graph";
import { createGraphMailClient, graphMailClient, type MailClient } from "@/features/integrations/entra/mail";
import type { Actor } from "@/server/actor";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan, rolesWith } from "@/server/authz";
import { config } from "@/server/config";
import { constantTimeEqual, decrypt, encrypt, randomToken } from "@/server/crypto";
import { db } from "@/server/db";
import { entraReady, loadEntraSettings } from "@/server/entra";
import { BadRequestError } from "@/server/errors";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, getSetting, getSettingFresh, writeSetting } from "@/server/settings";
import { requestHost, requestOrigin, type SiteSettings } from "@/server/site";
import { resolveSecret, rotateStoredSecret, setStoredSecret } from "@/server/stored-secrets";
import { createImapMailClient } from "./imap";

/**
 * How IT Hub reaches the help desk mailbox (decision 42):
 * - "signin": an Admin signs in to Microsoft as the mailbox (or as someone with Full Access to it)
 *   from Admin → Email. IT Hub keeps the refresh token (encrypted) and uses Graph with it. No
 *   Exchange PowerShell; the app registration needs the delegated Mail permissions below.
 * - "app": the app registration with Exchange's RBAC for Applications (Phase 2's way).
 * - "imap": a mail server outside Microsoft 365, with a username and password.
 */

export type MailConnection = "signin" | "app" | "imap";

/** Delegated permissions for "signin": the account's own mailbox, or one it has Full Access / Send As to. */
export const MAIL_SCOPES = [
  "offline_access",
  "openid",
  "profile",
  "email",
  "User.Read",
  // Senders not yet in IT Hub are looked up in the directory, as with the app registration.
  "User.Read.All",
  "Mail.ReadWrite",
  "Mail.ReadWrite.Shared",
  "Mail.Send",
  "Mail.Send.Shared",
].join(" ");

export const CONNECT_CALLBACK_PATH = "/api/email/connect/callback";

/**
 * Where the mailbox sign-in happens, so the redirect URI it gives Microsoft (and Admin → Email shows):
 * the internet address while remote access is on, as Cloudflare serves it over HTTPS (decision 44),
 * else the site's address (Admin → Address and HTTPS), else, until there's one, the request's.
 */
export function mailboxSignInBase(site: SiteSettings, headers?: Headers): string {
  return site.internetUrl ?? site.url ?? (headers && requestOrigin(headers)) ?? "";
}

/** That address when the request came in on another one: the mailbox sign-in starts there. */
export function mailboxSignInElsewhere(site: SiteSettings, headers: Headers): string | undefined {
  const base = mailboxSignInBase(site, headers);
  const here = requestHost(headers);
  return base && here && new URL(base).host !== here ? base : undefined;
}

/** The client for the mailbox as configured. Close it when done (IMAP keeps a connection). */
export async function createMailClient(fetchFn: typeof fetch = fetch): Promise<MailClient> {
  const connection = await getSettingFresh("email.connection");
  if (connection === "imap") return createImapMailClient();
  if (connection === "app") return createGraphMailClient(fetchFn);
  const client = graphMailClient(await graphHttp(fetchFn, undefined, signedInToken(fetchFn)));
  return {
    ...client,
    // Without User.Read.All consented, the directory can't be searched: senders are then found in
    // IT Hub's own directory (the AD sync) or go to email review.
    async findUser(address) {
      try {
        return await client.findUser(address);
      } catch (err) {
        if (err instanceof GraphError && (err.status === 403 || err.status === 401)) return null;
        throw err;
      }
    },
    // Access is whatever the signed-in account has; there's no app-wide permission to check.
    otherMailboxes: async () => [],
  };
}

// ── the signed-in account's tokens

export class MailboxSignInError extends Error {}

let cachedToken: { key: string; value: string; expiresAt: number } | null = null;

/** Forgets the cached access token (a new sign-in, or a disconnect). */
export function resetMailboxToken() {
  cachedToken = null;
}

const tokenUrl = (tenant: string) => `${config().ENTRA_LOGIN_URL.replace(/\/$/, "")}/${tenant}/oauth2/v2.0/token`;

const TokenResponse = z.object({
  access_token: z.string(),
  expires_in: z.number(),
  refresh_token: z.string().optional(),
});

/** An access token for the signed-in account, refreshed (and the refresh token rotated) as needed. */
function signedInToken(fetchFn: typeof fetch): GraphTokenSource {
  return async () => {
    const signin = await getSettingFresh("email.signin");
    if (!signin.account)
      throw new MailboxSignInError("No one has signed in to the mailbox yet. Sign in under Admin → Email.");
    const key = `${signin.account}|${signin.connectedAt}`;
    if (cachedToken?.key === key && cachedToken.expiresAt - 60_000 > Date.now()) return cachedToken.value;
    const [refresh, s] = await Promise.all([resolveSecret("email_refresh_token"), loadEntraSettings()]);
    if (!refresh.value)
      throw new MailboxSignInError("The mailbox sign-in is missing. Sign in again under Admin → Email.");
    const res = await fetchFn(tokenUrl(s.tenantId!), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: s.clientId!,
        client_secret: s.clientSecret!,
        grant_type: "refresh_token",
        refresh_token: refresh.value,
        scope: MAIL_SCOPES,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (body.error === "invalid_grant") {
        await alertSignInExpired(signin.account);
        throw new MailboxSignInError(
          `The mailbox sign-in for ${signin.account} has expired or was revoked (for example after a password change). An Admin needs to sign in again under Admin → Email.`,
        );
      }
      throw new GraphError(`Mailbox token refresh failed: HTTP ${res.status}`, res.status);
    }
    const t = TokenResponse.parse(await res.json());
    if (t.refresh_token && t.refresh_token !== refresh.value) {
      await rotateStoredSecret("email_refresh_token", t.refresh_token).catch((err: unknown) =>
        // The old refresh token keeps working for a while; the next refresh tries again.
        logger.warn({ err }, "couldn't save the mailbox's new refresh token"),
      );
    }
    cachedToken = { key, value: t.access_token, expiresAt: Date.now() + t.expires_in * 1000 };
    return t.access_token;
  };
}

const EXPIRED_STATE = "email.signinExpiredAlert";

/** Tells Admins (once a day at most) that the mailbox needs signing in again. */
async function alertSignInExpired(account: string) {
  const today = new Date().toISOString().slice(0, 10);
  const row = await db.systemState.findUnique({ where: { key: EXPIRED_STATE } });
  if ((row?.value as { day?: string } | null)?.day === today) return;
  const admins = await db.user.findMany({
    where: { isActive: true, roles: { hasSome: rolesWith("admin.settings") } },
    select: { id: true },
  });
  // Loaded here, not at the top: notify → outgoing mail → this module would be a cycle.
  const { notify } = await import("../service/notify");
  await mutate(systemActor(), async (tx) => {
    await tx.systemState.upsert({
      where: { key: EXPIRED_STATE },
      create: { key: EXPIRED_STATE, value: { day: today } },
      update: { value: { day: today } },
    });
    await notify(tx, {
      userIds: admins.map((a) => a.id),
      event: "email.signin_expired",
      title: "Sign in to the help desk mailbox again",
      body: `IT Hub can't read or send email: the sign-in for ${account} expired or was revoked. Sign in again under Admin → Email.`,
      link: "/admin/email",
    });
    await audit(tx, {
      action: "email.signin_expired",
      entityType: "setting",
      entityId: "email.signin",
      summary: `Mailbox sign-in for ${account} expired`,
    });
  });
}

// ── signing in (Admin → Email → Sign in to the mailbox)

const Pending = z.object({ state: z.string(), verifier: z.string(), redirectUri: z.string(), returnTo: z.string() });
type Pending = z.infer<typeof Pending>;

export const CONNECT_COOKIE = "ithub_mailbox_signin";

/** Only back to the Email pages. */
const safeReturn = (to: string | null | undefined) =>
  to === "/setup/email" || to === "/admin/email" ? to : "/admin/email";

/**
 * Starts the Microsoft sign-in for the mailbox: the URL to send the Admin to, and an encrypted
 * cookie that ties the answer to this browser (state and the PKCE verifier).
 */
export async function startMailboxSignIn(actor: Actor, opts: { baseUrl: string; returnTo?: string | null }) {
  assertCan(actor, "admin.settings");
  const [s, mailbox] = await Promise.all([loadEntraSettings(), getSetting("email.mailbox")]);
  if (!entraReady(s))
    throw new BadRequestError("Set up Microsoft sign-in first: the mailbox sign-in uses the same app.");
  if (!mailbox) throw new BadRequestError("Enter the help desk mailbox first.");
  const pending: Pending = {
    state: randomToken(24),
    verifier: randomToken(48),
    redirectUri: new URL(CONNECT_CALLBACK_PATH, opts.baseUrl).href,
    returnTo: safeReturn(opts.returnTo),
  };
  const challenge = createHash("sha256").update(pending.verifier).digest("base64url");
  const url = new URL(`${config().ENTRA_LOGIN_URL.replace(/\/$/, "")}/${s.tenantId}/oauth2/v2.0/authorize`);
  url.search = new URLSearchParams({
    client_id: s.clientId!,
    response_type: "code",
    redirect_uri: pending.redirectUri,
    response_mode: "query",
    scope: MAIL_SCOPES,
    state: pending.state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
    login_hint: mailbox,
  }).toString();
  return { url: url.href, cookie: encrypt(JSON.stringify(pending)) };
}

/** Where the callback sends the Admin back to, from the cookie (or the Email page). */
export function returnToFrom(cookie: string | undefined): string {
  try {
    return cookie ? Pending.parse(JSON.parse(decrypt(cookie))).returnTo : "/admin/email";
  } catch {
    return "/admin/email";
  }
}

/**
 * Finishes the sign-in: checks the answer belongs to this browser, swaps the code for tokens,
 * checks the account can open the help desk mailbox, and keeps the refresh token (encrypted).
 */
export async function finishMailboxSignIn(
  actor: Actor,
  q: { code?: string | null; state?: string | null; error?: string | null; errorDescription?: string | null },
  cookie: string | undefined,
  fetchFn: typeof fetch = fetch,
) {
  assertCan(actor, "admin.settings");
  let pending: Pending;
  try {
    pending = Pending.parse(JSON.parse(decrypt(cookie ?? "")));
  } catch {
    throw new BadRequestError("The sign-in took too long or was started in another browser. Try again.");
  }
  if (!q.state || !constantTimeEqual(q.state, pending.state))
    throw new BadRequestError("The sign-in answer didn't match. Try again.");
  if (q.error)
    throw new BadRequestError(
      q.error === "access_denied"
        ? "The sign-in was cancelled, or the permissions weren't granted."
        : `Microsoft said: ${q.errorDescription?.split("\n")[0] ?? q.error}`,
    );
  if (!q.code) throw new BadRequestError("Microsoft didn't send a sign-in code. Try again.");

  const [s, mailbox] = await Promise.all([loadEntraSettings(), getSetting("email.mailbox")]);
  const res = await fetchFn(tokenUrl(s.tenantId!), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: s.clientId!,
      client_secret: s.clientSecret!,
      grant_type: "authorization_code",
      code: q.code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
      scope: MAIL_SCOPES,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; error_description?: string };
    throw new BadRequestError(
      `Microsoft refused the sign-in: ${body.error_description?.split("\n")[0] ?? body.error ?? `HTTP ${res.status}`}`,
    );
  }
  const t = TokenResponse.parse(await res.json());
  if (!t.refresh_token)
    throw new BadRequestError(
      "Microsoft didn't allow staying signed in (offline_access). Check the app's permissions.",
    );

  // Who signed in, and can they open the help desk mailbox?
  const http = await graphHttp(fetchFn, s, async () => t.access_token);
  const me = z
    .object({ mail: z.string().nullish(), userPrincipalName: z.string().nullish() })
    .parse(await http.get("/me?$select=mail,userPrincipalName"));
  const account = (me.mail ?? me.userPrincipalName ?? "").toLowerCase();
  const access = await graphMailClient(http).inboxAccess(mailbox);
  if (access !== "ok")
    throw new BadRequestError(
      access === "missing"
        ? `Exchange doesn't know ${mailbox}. Check the mailbox address.`
        : `${account || "That account"} can't open ${mailbox}. Sign in as the mailbox itself, or give the account Full Access and Send As on it in Exchange.`,
    );

  const before = await getSettingFresh("email.connection");
  await mutate(actor, async (tx) => {
    await setStoredSecret(tx, actor, "email_refresh_token", t.refresh_token!);
    if (before === "imap") {
      // An IMAP place in the Inbox means nothing to Graph: read from now.
      const state = { since: new Date().toISOString() };
      await tx.systemState.upsert({
        where: { key: "email.intake" },
        create: { key: "email.intake", value: state },
        update: { value: state },
      });
    }
    await writeSetting(tx, actor, "email.signin", {
      account,
      connectedAt: new Date().toISOString(),
      byUserId: actor.userId,
    });
    await writeSetting(tx, actor, "email.connection", "signin");
    await audit(tx, {
      action: "email.signin",
      entityType: "setting",
      entityId: "email.signin",
      summary: `Signed in to ${mailbox} as ${account}`,
    });
  });
  clearSettingsCache();
  resetMailboxToken();
  return { account, returnTo: pending.returnTo };
}

/** Forgets the mailbox sign-in (the refresh token and who signed in). */
export async function signOutMailbox(actor: Actor) {
  assertCan(actor, "admin.settings");
  await mutate(actor, async (tx) => {
    await setStoredSecret(tx, actor, "email_refresh_token", "");
    await writeSetting(tx, actor, "email.signin", { account: "", connectedAt: "", byUserId: null });
  });
  resetMailboxToken();
}
