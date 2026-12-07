import "server-only";
import { z } from "zod";
import { logger } from "@/server/logger";

/**
 * NinjaOne Public API v2 client for bringing tickets over (decision 45, PLAN.md §10.9). Read-only:
 * an "API Services (machine-to-machine)" app with the Monitoring scope, Client Credentials grant.
 * Shapes follow NinjaOne's OpenAPI document (fields NinjaOne leaves out or sends as null are
 * optional here). Rate limited client-side, backs off on 429 and 5xx, renews the token on 401.
 */

export interface NinjaOneConfig {
  /** The instance, e.g. https://app.ninjarmm.com (no path). */
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** Requests per minute to stay under (default 120). */
  perMinute?: number;
  fetchImpl?: typeof fetch;
  /** For tests: how to wait (backoff, pacing). */
  sleep?: (ms: number) => Promise<void>;
}

/** NinjaOne leaves fields out or sends null: either way, an optional key here. */
const nullish = <T extends z.ZodType>(t: T) =>
  t
    .nullish()
    .transform((v) => v ?? undefined)
    .optional();

export const N1Board = z
  .object({
    id: z.number(),
    name: nullish(z.string()),
    description: nullish(z.string()),
    system: nullish(z.boolean()),
    ticketCount: nullish(z.number()),
  })
  .loose();
export type N1Board = z.output<typeof N1Board>;

export const N1Status = z
  .object({
    statusId: z.number(),
    name: nullish(z.string()),
    displayName: nullish(z.string()),
    parentId: nullish(z.number()),
  })
  .loose();
export type N1Status = z.output<typeof N1Status>;

export const N1Ticket = z
  .object({
    id: z.number(),
    version: nullish(z.number()),
    subject: nullish(z.string()),
    status: nullish(
      z.object({
        statusId: nullish(z.number()),
        name: nullish(z.string()),
        displayName: nullish(z.string()),
        parentId: nullish(z.number()),
      }),
    ),
    type: nullish(z.string()),
    priority: nullish(z.string()),
    severity: nullish(z.string()),
    requesterUid: nullish(z.string()),
    assignedAppUserId: nullish(z.number()),
    clientId: nullish(z.number()),
    locationId: nullish(z.number()),
    nodeId: nullish(z.number()),
    tags: nullish(z.array(z.string())),
    ccList: nullish(z.object({ uids: nullish(z.array(z.string())), emails: nullish(z.array(z.string())) })),
    source: nullish(z.string()),
    createTime: nullish(z.number()),
    deleted: nullish(z.boolean()),
  })
  .loose();
export type N1Ticket = z.output<typeof N1Ticket>;

export const N1LogEntry = z
  .object({
    id: z.number(),
    appUserContactUid: nullish(z.string()),
    appUserContactId: nullish(z.number()),
    appUserContactType: nullish(z.string()),
    type: nullish(z.string()),
    body: nullish(z.string()),
    htmlBody: nullish(z.string()),
    publicEntry: nullish(z.boolean()),
    system: nullish(z.boolean()),
    createTime: nullish(z.number()),
  })
  .loose();
export type N1LogEntry = z.output<typeof N1LogEntry>;

export const N1Person = z
  .object({
    uid: nullish(z.string()),
    id: nullish(z.number()),
    firstName: nullish(z.string()),
    lastName: nullish(z.string()),
    email: nullish(z.string()),
    userType: nullish(z.string()),
    naturalId: nullish(z.union([z.string(), z.number()])),
  })
  .loose();
export type N1Person = z.output<typeof N1Person>;

/** A board run's rows: the board's columns, whatever they are; `id` is the ticket. */
export type BoardRow = Record<string, unknown>;

export type NinjaOneErrorKind = "auth" | "scope" | "unreachable" | "api" | "data";

export class NinjaOneError extends Error {
  constructor(
    message: string,
    readonly kind: NinjaOneErrorKind,
    readonly status?: number,
  ) {
    super(message);
    this.name = "NinjaOneError";
  }
}

/** What the sync needs from NinjaOne (the client, or a stand-in in tests). */
export interface NinjaOneApi {
  boards(): Promise<N1Board[]>;
  statuses(): Promise<N1Status[]>;
  /** The board's tickets, a page at a time. */
  boardRows(boardId: number): AsyncIterable<BoardRow[]>;
  /** null: the ticket is gone (deleted in NinjaOne, or no longer visible). */
  ticket(id: number): Promise<N1Ticket | null>;
  logEntries(ticketId: number): Promise<N1LogEntry[]>;
  /** Technicians, end users and contacts. */
  people(): Promise<N1Person[]>;
  readonly requests: number;
}

const PAGE = 100; // board rows per request
const PEOPLE_PAGE = 500;
const LOG_PAGE = 500;

/** The ticket id in a board row (`id`; some boards may call it `ticketId`). */
export function rowTicketId(row: BoardRow): number | undefined {
  const v = row.id ?? row.ticketId;
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
}

export class NinjaOneClient implements NinjaOneApi {
  private readonly base: string;
  private readonly minGapMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private token?: { value: string; until: number };
  private nextAt = 0;
  requests = 0;

  constructor(private readonly cfg: NinjaOneConfig) {
    this.base = cfg.baseUrl.replace(/\/+$/, "");
    this.minGapMs = 60_000 / (cfg.perMinute ?? 120);
    this.fetchImpl = cfg.fetchImpl ?? fetch;
    this.sleep = cfg.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async throttle() {
    const now = Date.now();
    const wait = this.nextAt - now;
    this.nextAt = Math.max(now, this.nextAt) + this.minGapMs;
    if (wait > 0) await this.sleep(wait);
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(30_000), redirect: "manual" });
    } catch (err) {
      throw new NinjaOneError(
        `Can't reach NinjaOne at ${this.base}: ${(err as Error).message}`.slice(0, 300),
        "unreachable",
      );
    }
  }

  /** A Client Credentials token for the Monitoring scope, kept until a minute before it expires. */
  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.until) return this.token.value;
    await this.throttle();
    this.requests++;
    const res = await this.send(`${this.base}/ws/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: this.cfg.clientId,
        client_secret: this.cfg.clientSecret,
        scope: "monitoring",
      }),
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; error_description?: string };
      const scope = /scope/i.test(`${body.error ?? ""} ${body.error_description ?? ""}`);
      throw new NinjaOneError(
        scope
          ? "NinjaOne refused the Monitoring scope: tick Monitoring on the API app (Administration → Apps → API)."
          : "NinjaOne refused the client ID or secret. Check them, and that the app allows the Client Credentials grant.",
        scope ? "scope" : "auth",
        res.status,
      );
    }
    if (res.status >= 300 && res.status < 400) {
      throw new NinjaOneError(
        "NinjaOne redirected the sign-in; check the address (the one you sign in to NinjaOne at).",
        "api",
        res.status,
      );
    }
    if (!res.ok) throw new NinjaOneError(`NinjaOne's token endpoint returned ${res.status}.`, "api", res.status);
    const parsed = z
      .object({ access_token: z.string().min(1), expires_in: z.coerce.number().optional() })
      .safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      throw new NinjaOneError("NinjaOne's token endpoint didn't return a token; check the address.", "api");
    }
    const ttl = Math.max(60, parsed.data.expires_in ?? 3600);
    this.token = { value: parsed.data.access_token, until: Date.now() + (ttl - 60) * 1000 };
    return this.token.value;
  }

  /** An API call with pacing and retries; null for 404 when `allow404`. */
  async call(
    method: "GET" | "POST",
    path: string,
    opts: { body?: unknown; allow404?: boolean } = {},
  ): Promise<unknown> {
    let renewed = false;
    for (let attempt = 1; ; attempt++) {
      const token = await this.accessToken();
      await this.throttle();
      this.requests++;
      let res: Response;
      try {
        res = await this.send(`${this.base}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
          },
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        });
      } catch (err) {
        if (attempt >= 4) throw err;
        await this.sleep(1000 * 2 ** attempt);
        continue;
      }
      if (res.status === 401 && !renewed) {
        renewed = true; // the token expired early or was revoked: get a new one, once
        this.token = undefined;
        continue;
      }
      if (res.status === 404 && opts.allow404) return null;
      if (res.status === 429 && attempt < 6) {
        const retry = Number(res.headers.get("retry-after") ?? "") || 5 * attempt;
        logger.warn({ retry }, "NinjaOne rate limit; waiting");
        await this.sleep(retry * 1000);
        continue;
      }
      if (res.status >= 500 && attempt < 4) {
        await this.sleep(1000 * 2 ** attempt);
        continue;
      }
      const where = path.split("?")[0]!.replace(/\/\d+/g, "/{id}");
      if (res.status === 401) throw new NinjaOneError("NinjaOne refused IT Hub's token.", "auth", 401);
      if (res.status === 403) {
        throw new NinjaOneError(
          `NinjaOne refused ${where}: the API app needs the Monitoring scope, and ticketing must be on in NinjaOne.`,
          "scope",
          403,
        );
      }
      if (!res.ok)
        throw new NinjaOneError(`NinjaOne returned ${res.status} for ${method} ${where}.`, "api", res.status);
      return res.status === 204
        ? null
        : res.json().catch(() => {
            throw new NinjaOneError(`NinjaOne's answer to ${where} wasn't JSON.`, "data");
          });
    }
  }

  private parse<T extends z.ZodType>(schema: T, value: unknown, what: string): z.output<T> {
    const r = schema.safeParse(value);
    if (!r.success) {
      const i = r.error.issues[0];
      throw new NinjaOneError(
        `NinjaOne's ${what} isn't shaped as expected (${i?.path.join(".") || "item"}: ${i?.message}).`,
        "data",
      );
    }
    return r.data;
  }

  /** Items of a list, each checked on its own so one odd item doesn't stop the run. */
  private items<T extends z.ZodType>(schema: T, value: unknown, what: string): Array<z.output<T>> {
    const list = this.parse(z.array(z.unknown()), value, what);
    const out: Array<z.output<T>> = [];
    for (const item of list) {
      const r = schema.safeParse(item);
      if (r.success) out.push(r.data);
      else logger.warn({ what, issue: r.error.issues[0]?.message }, "NinjaOne item skipped: unexpected shape");
    }
    return out;
  }

  async boards() {
    return this.items(N1Board, await this.call("GET", "/v2/ticketing/trigger/boards"), "board list");
  }

  async statuses() {
    return this.items(N1Status, await this.call("GET", "/v2/ticketing/statuses"), "status list");
  }

  async *boardRows(boardId: number): AsyncIterable<BoardRow[]> {
    let cursor: number | undefined;
    for (let page = 0; page < 10_000; page++) {
      const res = this.parse(
        z
          .object({
            data: nullish(z.array(z.record(z.string(), z.unknown()))),
            metadata: nullish(z.object({ lastCursorId: nullish(z.number()) }).loose()),
          })
          .loose(),
        await this.call("POST", `/v2/ticketing/trigger/board/${boardId}/run`, {
          body: { pageSize: PAGE, ...(cursor !== undefined ? { lastCursorId: cursor } : {}) },
        }),
        "board run",
      );
      const rows = res.data ?? [];
      if (rows.length) yield rows;
      const next = res.metadata?.lastCursorId;
      // The last page is short; a cursor that doesn't move would loop forever.
      if (rows.length < PAGE || next === undefined || next === cursor) return;
      cursor = next;
    }
  }

  async ticket(id: number) {
    const v = await this.call("GET", `/v2/ticketing/ticket/${id}`, { allow404: true });
    return v === null ? null : this.parse(N1Ticket, v, `ticket ${id}`);
  }

  async logEntries(ticketId: number) {
    const seen = new Map<number, N1LogEntry>();
    let anchor: number | undefined;
    for (let page = 0; page < 50; page++) {
      const q = new URLSearchParams({ pageSize: String(LOG_PAGE) });
      if (anchor !== undefined) q.set("anchorId", String(anchor));
      const v = await this.call("GET", `/v2/ticketing/ticket/${ticketId}/log-entry?${q}`, { allow404: true });
      if (v === null) break;
      const list = this.items(N1LogEntry, v, `ticket ${ticketId}'s log`);
      const before = seen.size;
      for (const e of list) seen.set(e.id, e);
      if (list.length < LOG_PAGE || seen.size === before) break;
      anchor = list[list.length - 1]!.id;
    }
    return [...seen.values()].sort((a, b) => (a.createTime ?? 0) - (b.createTime ?? 0) || a.id - b.id);
  }

  async people() {
    const out = new Map<string, N1Person>();
    let anchor: number | undefined;
    for (let page = 0; page < 1000; page++) {
      const q = new URLSearchParams({ pageSize: String(PEOPLE_PAGE) });
      if (anchor !== undefined) q.set("anchorNaturalId", String(anchor));
      const list = this.items(N1Person, await this.call("GET", `/v2/ticketing/app-user-contact?${q}`), "user list");
      const before = out.size;
      for (const p of list) out.set(p.uid ?? `${p.userType}:${p.id}`, p);
      const last = list[list.length - 1];
      const next = Number(last?.naturalId ?? last?.id);
      if (list.length < PEOPLE_PAGE || out.size === before || !Number.isFinite(next) || next === anchor) break;
      anchor = next;
    }
    return [...out.values()];
  }
}
