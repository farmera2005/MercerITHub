import "server-only";
import { z } from "zod";

/**
 * The bot's own token (client credentials), for sending to Teams. The SDK would get it through
 * MSAL; IT Hub gets it itself, so the Teams stand-in can issue it in development and tests and
 * "Save and check" can say exactly what Entra didn't like.
 */

export class BotTokenError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface BotCredentials {
  tenantId: string;
  appId: string;
  secret: string;
  /** The cloud's login address, e.g. https://login.microsoftonline.com. */
  loginEndpoint: string;
}

type FetchFn = typeof fetch;

/** What Entra's answer to a failed token request means, in words for the Admin page. */
export function explainTokenError(status: number, body: unknown): string {
  const desc = (body as { error_description?: unknown } | null)?.error_description;
  const code = typeof desc === "string" ? /AADSTS(\d+)/.exec(desc)?.[1] : undefined;
  switch (code) {
    case "7000215":
      return "Microsoft says the client secret is wrong. Copy the secret's Value (not its ID) again.";
    case "7000222":
      return "The client secret has expired. Make a new one in the bot's app registration.";
    case "700016":
      return "Microsoft doesn't know this app ID in your tenant. Check the bot's app ID, and that the bot is registered single-tenant in your tenant.";
    case "90002":
    case "90023":
      return "Microsoft doesn't know your tenant. Check Microsoft sign-in's tenant ID.";
    default:
      return `Microsoft refused the bot's sign-in (HTTP ${status}${code ? `, AADSTS${code}` : ""}).`;
  }
}

/** One app token for `scope`. */
export async function requestBotToken(
  c: BotCredentials,
  scope: string,
  fetchFn: FetchFn = fetch,
): Promise<{ token: string; expiresAt: number }> {
  const url = `${c.loginEndpoint.replace(/\/$/, "")}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: c.appId,
        client_secret: c.secret,
        scope,
        grant_type: "client_credentials",
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new BotTokenError(`Couldn't reach ${new URL(url).host} to sign the bot in.`, 0);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new BotTokenError(explainTokenError(res.status, body), res.status);
  const parsed = z.object({ access_token: z.string(), expires_in: z.coerce.number() }).safeParse(body);
  if (!parsed.success) throw new BotTokenError("Microsoft's answer had no token in it.", res.status);
  return { token: parsed.data.access_token, expiresAt: Date.now() + parsed.data.expires_in * 1000 };
}

/** A token function for the SDK (`AppOptions.token`), caching each scope's token until near expiry. */
export function botTokenProvider(c: BotCredentials, fetchFn: FetchFn = fetch) {
  const cache = new Map<string, { token: string; expiresAt: number }>();
  return async (scope: string | string[]): Promise<string> => {
    const s = Array.isArray(scope) ? scope.join(" ") : scope;
    const hit = cache.get(s);
    if (hit && hit.expiresAt - 5 * 60_000 > Date.now()) return hit.token;
    const fresh = await requestBotToken(c, s, fetchFn);
    cache.set(s, fresh);
    return fresh.token;
  };
}
