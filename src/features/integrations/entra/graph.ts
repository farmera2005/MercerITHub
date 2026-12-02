import "server-only";
import { z } from "zod";
import { config } from "@/server/config";
import { entraReady, loadEntraSettings, type EntraSettings } from "@/server/entra";

/**
 * Microsoft Graph client (application permissions, client-credentials flow).
 * Phase 1 needs User.Read.All and GroupMember.Read.All (admin consent).
 */

export const GraphUser = z.object({
  id: z.string(),
  displayName: z.string().nullable().optional(),
  mail: z.string().nullable().optional(),
  userPrincipalName: z.string().nullable().optional(),
  jobTitle: z.string().nullable().optional(),
  department: z.string().nullable().optional(),
  officeLocation: z.string().nullable().optional(),
  accountEnabled: z.boolean().nullable().optional(),
  userType: z.string().nullable().optional(),
  businessPhones: z.array(z.string()).nullable().optional(),
  mobilePhone: z.string().nullable().optional(),
  manager: z.object({ id: z.string() }).nullable().optional(),
});
export type GraphUser = z.infer<typeof GraphUser>;

export const GraphGroup = z.object({
  id: z.string(),
  displayName: z.string(),
  description: z.string().nullable().optional(),
  mail: z.string().nullable().optional(),
});
export type GraphGroup = z.infer<typeof GraphGroup>;

export interface GraphClient {
  listUsers(): AsyncIterable<GraphUser>;
  listGroupMemberIds(groupId: string): Promise<string[]>;
  searchGroups(query: string): Promise<GraphGroup[]>;
  getGroup(groupId: string): Promise<GraphGroup | null>;
}

export const USER_SELECT =
  "id,displayName,mail,userPrincipalName,jobTitle,department,officeLocation,accountEnabled,userType,businessPhones,mobilePhone";

type FetchFn = typeof fetch;

/** Graph is usable: Microsoft sign-in is set up (installer or setup wizard) and not the dev stand-in. */
export async function graphConfigured(): Promise<boolean> {
  if (config().ENTRA_GRAPH_DISABLED) return false;
  return entraReady(await loadEntraSettings());
}

export class GraphError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface GraphHttp {
  /** A request to Graph (`/users/…` is relative to v1.0). Retries throttling and server errors. */
  request(
    method: string,
    url: string,
    opts?: { headers?: Record<string, string>; body?: string; okStatuses?: number[] },
  ): Promise<Response>;
  /** GET as JSON; null on 404. */
  get(url: string, headers?: Record<string, string>): Promise<unknown>;
}

/** Gives an access token for Graph (the app's own, or a signed-in account's). */
export type GraphTokenSource = () => Promise<string>;

/**
 * Access to Graph: client credentials by default, or `tokenSource` (the help desk mailbox's
 * signed-in account, decision 42). `fetchFn` and `settings` are injectable for tests and checks.
 */
export async function graphHttp(
  fetchFn: FetchFn = fetch,
  settings?: EntraSettings,
  tokenSource?: GraphTokenSource,
): Promise<GraphHttp> {
  const s = settings ?? (await loadEntraSettings());
  if (!entraReady(s)) throw new Error("Graph is not configured (tenant, client id, client secret).");
  const { tenantId: tenant, clientId, clientSecret: secret } = s;
  const { GRAPH_URL, ENTRA_LOGIN_URL } = config();
  const graph = GRAPH_URL.replace(/\/$/, "");

  let token: { value: string; expiresAt: number } | undefined;

  async function accessToken(): Promise<string> {
    if (tokenSource) return tokenSource();
    if (token && token.expiresAt - 60_000 > Date.now()) return token.value;
    const res = await fetchFn(`${ENTRA_LOGIN_URL.replace(/\/$/, "")}/${tenant}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId!,
        client_secret: secret!,
        scope: "https://graph.microsoft.com/.default",
        grant_type: "client_credentials",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new GraphError(`Graph token request failed: HTTP ${res.status}`, res.status);
    const body = z.object({ access_token: z.string(), expires_in: z.number() }).parse(await res.json());
    token = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
    return token.value;
  }

  const absolute = (url: string) => (/^https?:\/\//.test(url) ? url : `${graph}/v1.0${url}`);

  async function request(
    method: string,
    url: string,
    opts: { headers?: Record<string, string>; body?: string; okStatuses?: number[] } = {},
  ): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchFn(absolute(url), {
        method,
        headers: { authorization: `Bearer ${await accessToken()}`, ...opts.headers },
        body: opts.body,
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 429 || res.status >= 500) {
        if (attempt >= 4) throw new GraphError(`Graph ${method} failed: HTTP ${res.status}`, res.status);
        const wait = Number(res.headers.get("retry-after") ?? 2 ** attempt) * 1000;
        await new Promise((r) => setTimeout(r, Math.min(wait, 30_000)));
        continue;
      }
      if (!res.ok && !(opts.okStatuses ?? []).includes(res.status)) {
        const path = new URL(res.url || absolute(url), graph).pathname;
        throw new GraphError(`Graph ${method} ${path} failed: HTTP ${res.status}`, res.status);
      }
      return res;
    }
  }

  return {
    request,
    async get(url, headers = {}) {
      const res = await request("GET", url, { headers, okStatuses: [404] });
      return res.status === 404 ? null : res.json();
    },
  };
}

/** Real Graph client. `fetchFn` and `settings` are injectable for tests and the setup check. */
export async function createGraphClient(fetchFn: FetchFn = fetch, settings?: EntraSettings): Promise<GraphClient> {
  const { get } = await graphHttp(fetchFn, settings);

  async function* paged<T>(firstUrl: string, item: z.ZodType<T>, headers?: Record<string, string>): AsyncIterable<T> {
    let next: string | undefined = firstUrl;
    while (next) {
      const page = z
        .object({ value: z.array(z.unknown()), "@odata.nextLink": z.string().optional() })
        .parse(await get(next, headers));
      for (const v of page.value) yield item.parse(v);
      next = page["@odata.nextLink"];
    }
  }

  return {
    listUsers: () => paged(`/users?$select=${USER_SELECT}&$expand=manager($select=id)&$top=999`, GraphUser),
    async listGroupMemberIds(groupId) {
      const ids: string[] = [];
      const Member = z.object({ id: z.string() });
      for await (const m of paged(
        `/groups/${encodeURIComponent(groupId)}/transitiveMembers/microsoft.graph.user?$select=id&$top=999`,
        Member,
      )) {
        ids.push(m.id.toLowerCase());
      }
      return ids;
    },
    async searchGroups(query) {
      const q = query.replace(/["\\]/g, "");
      const result: GraphGroup[] = [];
      for await (const g of paged(
        `/groups?$search="displayName:${encodeURIComponent(q)}"&$select=id,displayName,description,mail&$top=25`,
        GraphGroup,
        { ConsistencyLevel: "eventual" },
      )) {
        result.push(g);
        if (result.length >= 25) break;
      }
      return result;
    },
    async getGroup(groupId) {
      const g = await get(`/groups/${encodeURIComponent(groupId)}?$select=id,displayName,description,mail`);
      return g ? GraphGroup.parse(g) : null;
    },
  };
}
