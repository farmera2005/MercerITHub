import { describe, expect, it } from "vitest";
import { NinjaOneClient, NinjaOneError, rowTicketId } from "./client";

type Handler = (req: { method: string; path: string; body: string; headers: Headers }) => Response | Promise<Response>;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function fakeNinja(api: Handler) {
  const calls: Array<{ method: string; path: string; body: string }> = [];
  let tokens = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
    const method = init?.method ?? "GET";
    const path = url.pathname + url.search;
    calls.push({ method, path, body });
    if (url.pathname === "/ws/oauth/token") {
      tokens++;
      return json(200, { access_token: `t${tokens}`, expires_in: 3600, token_type: "bearer" });
    }
    return api({ method, path, body, headers: new Headers(init?.headers) });
  }) as typeof fetch;
  const client = new NinjaOneClient({
    baseUrl: "https://eu.ninjarmm.com/",
    clientId: "cid",
    clientSecret: "secret",
    perMinute: 60_000,
    fetchImpl,
    sleep: async () => {},
  });
  return { client, calls, tokenCount: () => tokens };
}

describe("NinjaOne client", () => {
  it("gets a Client Credentials token for the Monitoring scope, once, and sends it", async () => {
    const seen: string[] = [];
    const { client, calls, tokenCount } = fakeNinja(({ headers }) => {
      seen.push(headers.get("authorization") ?? "");
      return json(200, [{ statusId: 1000, name: "NEW" }]);
    });
    await client.statuses();
    await client.statuses();
    expect(tokenCount()).toBe(1);
    const form = new URLSearchParams(calls[0]!.body);
    expect(calls[0]!.path).toBe("/ws/oauth/token");
    expect(Object.fromEntries(form)).toEqual({
      grant_type: "client_credentials",
      client_id: "cid",
      client_secret: "secret",
      scope: "monitoring",
    });
    expect(seen).toEqual(["Bearer t1", "Bearer t1"]);
  });

  it("renews the token once on 401", async () => {
    let n = 0;
    const { client, tokenCount } = fakeNinja(() => (++n === 1 ? json(401, {}) : json(200, [])));
    await expect(client.boards()).resolves.toEqual([]);
    expect(tokenCount()).toBe(2);
  });

  it("waits and retries on 429 and 5xx", async () => {
    let n = 0;
    const { client } = fakeNinja(() => {
      n++;
      if (n === 1) return json(429, {}, { "retry-after": "1" });
      if (n === 2) return json(503, {});
      return json(200, [{ id: 1, name: "All tickets", system: true, ticketCount: 3 }]);
    });
    expect(await client.boards()).toEqual([{ id: 1, name: "All tickets", system: true, ticketCount: 3 }]);
    expect(n).toBe(3);
  });

  it("explains a refused secret and a missing scope", async () => {
    const refused = new NinjaOneClient({
      baseUrl: "https://app.ninjarmm.com",
      clientId: "x",
      clientSecret: "y",
      fetchImpl: (async () => json(401, { error: "invalid_client" })) as typeof fetch,
    });
    await expect(refused.boards()).rejects.toMatchObject({ kind: "auth" });
    const noScope = new NinjaOneClient({
      baseUrl: "https://app.ninjarmm.com",
      clientId: "x",
      clientSecret: "y",
      fetchImpl: (async () => json(400, { error: "invalid_scope" })) as typeof fetch,
    });
    await expect(noScope.boards()).rejects.toMatchObject({ kind: "scope" });
    const { client } = fakeNinja(() => json(403, {}));
    await expect(client.statuses()).rejects.toBeInstanceOf(NinjaOneError);
  });

  it("pages through a board with lastCursorId until a short page", async () => {
    const bodies: unknown[] = [];
    const { client } = fakeNinja(({ body }) => {
      const b = JSON.parse(body) as { pageSize: number; lastCursorId?: number };
      bodies.push(b);
      const start = (b.lastCursorId ?? 0) + 1;
      const count = start > 200 ? 30 : 100;
      const data = Array.from({ length: count }, (_, i) => ({ id: start + i, summary: `T${start + i}` }));
      return json(200, { data, metadata: { lastCursorId: data.at(-1)!.id } });
    });
    const ids: number[] = [];
    for await (const rows of client.boardRows(7)) ids.push(...rows.map((r) => rowTicketId(r)!));
    expect(ids).toHaveLength(230);
    expect(bodies).toEqual([
      { pageSize: 100 },
      { pageSize: 100, lastCursorId: 100 },
      { pageSize: 100, lastCursorId: 200 },
    ]);
  });

  it("stops when the cursor doesn't move", async () => {
    let n = 0;
    const { client } = fakeNinja(() => {
      n++;
      const data = Array.from({ length: 100 }, (_, i) => ({ id: i + 1 }));
      return json(200, { data, metadata: { lastCursorId: 100 } });
    });
    let pages = 0;
    for await (const _ of client.boardRows(1)) pages++;
    expect(pages).toBe(2);
    expect(n).toBe(2);
  });

  it("reads a ticket (null when gone), its log in time order, and every person", async () => {
    const { client, calls } = fakeNinja(({ path }) => {
      if (path.startsWith("/v2/ticketing/ticket/5/log-entry"))
        return json(200, [
          { id: 2, type: "COMMENT", body: "b", createTime: 20, publicEntry: null },
          { id: 1, type: "DESCRIPTION", body: "a", createTime: 10 },
        ]);
      if (path === "/v2/ticketing/ticket/5") return json(200, { id: 5, subject: "Hi", status: null, tags: null });
      if (path === "/v2/ticketing/ticket/6") return json(404, { resultCode: "TICKET_NOT_FOUND" });
      if (path.startsWith("/v2/ticketing/app-user-contact")) {
        const anchor = Number(new URL(`https://x${path}`).searchParams.get("anchorNaturalId") ?? 0);
        const all = Array.from({ length: 700 }, (_, i) => ({
          uid: `u${i + 1}`,
          id: i + 1,
          email: `p${i + 1}@x.test`,
          naturalId: String(i + 1),
        }));
        return json(200, all.filter((p) => Number(p.naturalId) > anchor).slice(0, 500));
      }
      return json(404, {});
    });
    expect(await client.ticket(5)).toMatchObject({ id: 5, subject: "Hi", status: undefined, tags: undefined });
    expect(await client.ticket(6)).toBeNull();
    expect((await client.logEntries(5)).map((e) => e.id)).toEqual([1, 2]);
    expect(await client.people()).toHaveLength(700);
    expect(calls.filter((c) => c.path.startsWith("/v2/ticketing/app-user-contact")).map((c) => c.path)).toEqual([
      "/v2/ticketing/app-user-contact?pageSize=500",
      "/v2/ticketing/app-user-contact?pageSize=500&anchorNaturalId=500",
    ]);
  });

  it("finds the ticket id in a board row", () => {
    expect(rowTicketId({ id: 12 })).toBe(12);
    expect(rowTicketId({ ticketId: "13" })).toBe(13);
    expect(rowTicketId({ summary: "x" })).toBeUndefined();
  });
});
