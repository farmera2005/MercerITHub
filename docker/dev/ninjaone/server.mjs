// Local stand-in for the NinjaOne Public API endpoints IT Hub reads (decision 45), for development
// and automated tests ONLY. Never deployed.
//
//   node docker/dev/ninjaone/server.mjs     (NINJAONE_PORT defaults to 4800)
//
// In Admin → NinjaOne, enter http://localhost:4800 as the address, client ID "ithub-ninjaone" and
// secret "ninjaone-dev-secret" (or NINJAONE_CLIENT_ID / NINJAONE_CLIENT_SECRET).
//
// It imitates, with the shapes of NinjaOne's OpenAPI document: the Client Credentials token
// (scope "monitoring" required), boards and running one (cursor paging), a ticket, its log entries,
// ticket statuses, and the users and contacts list. Times are seconds since 1970, as NinjaOne's.
//
// Test controls:
//   POST /_test/reset                      back to the demo data
//   POST /_test/ticket   {id?, ...fields}  add a ticket or change one (bumps its version)
//   POST /_test/comment  {ticketId, body, htmlBody?, publicEntry?, author? (an email)}
//   POST /_test/delete   {id}              the ticket is gone (404)
//   POST /_test/throttle {count}           the next requests get 429 (Retry-After: 1)
//   GET  /_test/requests                   how many API calls were made, by path
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const PORT = Number(process.env.NINJAONE_PORT ?? 4800);
const CLIENT_ID = process.env.NINJAONE_CLIENT_ID ?? "ithub-ninjaone";
const CLIENT_SECRET = process.env.NINJAONE_CLIENT_SECRET ?? "ninjaone-dev-secret";

const STATUSES = [
  { statusId: 1000, name: "NEW", displayName: "New" },
  { statusId: 2000, name: "OPEN", displayName: "Open" },
  { statusId: 3000, name: "WAITING", displayName: "Waiting" },
  { statusId: 4000, name: "PAUSED", displayName: "Paused" },
  { statusId: 5000, name: "RESOLVED", displayName: "Resolved" },
  { statusId: 6000, name: "CLOSED", displayName: "Closed" },
  { statusId: 1001, name: "IN_PROGRESS_DESK", displayName: "Desk working", parentId: 2000 },
];
const statusById = (id) => STATUSES.find((s) => s.statusId === id) ?? STATUSES[0];

const PEOPLE = [
  {
    uid: "c1000000-0000-4000-8000-000000000001",
    id: 11,
    firstName: "Alex",
    lastName: "Agent",
    email: "agent@ithub.test",
    userType: "TECHNICIAN",
  },
  {
    uid: "c1000000-0000-4000-8000-000000000002",
    id: 12,
    firstName: "Taylor",
    lastName: "Tech",
    email: "taylor.tech@ithub.test",
    userType: "TECHNICIAN",
  },
  {
    uid: "c1000000-0000-4000-8000-000000000003",
    id: 21,
    firstName: "Riley",
    lastName: "Requester",
    email: "requester@ithub.test",
    userType: "END_USER",
  },
  {
    uid: "c1000000-0000-4000-8000-000000000004",
    id: 22,
    firstName: "Pat",
    lastName: "Former",
    email: "pat.former@ithub.test",
    userType: "END_USER",
  },
  {
    uid: "c1000000-0000-4000-8000-000000000005",
    id: 31,
    firstName: "Vic",
    lastName: "Vendor",
    email: null,
    userType: "CONTACT",
  },
].map((p, i) => ({ ...p, clientId: 1, naturalId: String(i + 1) }));
const person = (email) => PEOPLE.find((p) => p.email === email);

const DAY = 86_400;
const T0 = Date.UTC(2026, 9, 1, 9, 0, 0) / 1000; // 1 Oct 2026, 09:00 UTC

let state;
function reset() {
  state = { tickets: new Map(), logs: new Map(), nextLogId: 9000, throttle: 0, requests: {} };
  const add = (t, entries) => {
    const ticket = {
      id: t.id,
      version: 1,
      nodeId: null,
      clientId: 1,
      locationId: 1,
      assignedAppUserId: t.assignee ? person(t.assignee).id : null,
      requesterUid: t.requester ? person(t.requester).uid : null,
      subject: t.subject,
      status: { ...statusById(t.status), parentId: statusById(t.status).parentId ?? null },
      type: t.type,
      priority: t.priority,
      severity: t.severity,
      ticketFormId: 1,
      source: "EMAIL",
      tags: t.tags ?? [],
      ccList: { uids: [], emails: t.cc ?? [] },
      createTime: t.created,
      deleted: false,
      attributeValues: [],
    };
    state.tickets.set(t.id, ticket);
    state.logs.set(
      t.id,
      entries.map(([who, type, html, pub, at]) => ({
        id: state.nextLogId++,
        appUserContactUid: who ? person(who).uid : null,
        appUserContactId: who ? person(who).id : null,
        appUserContactType: who ? person(who).userType : null,
        type,
        body: html.replace(/<[^>]+>/g, ""),
        htmlBody: html,
        publicEntry: pub,
        system: false,
        createTime: at,
        changeDiff: null,
        timeTracked: 0,
      })),
    );
    ticket.updateTime = Math.max(t.created, ...state.logs.get(t.id).map((e) => e.createTime));
  };
  add(
    {
      id: 1201,
      subject: "VPN drops every few minutes at Hoopeston",
      status: 6000,
      type: "PROBLEM",
      priority: "HIGH",
      severity: "MAJOR",
      requester: "requester@ithub.test",
      assignee: "agent@ithub.test",
      created: T0,
      tags: ["vpn"],
    },
    [
      [
        "requester@ithub.test",
        "DESCRIPTION",
        "<p>The VPN disconnects every 5 minutes since this morning.</p>",
        true,
        T0,
      ],
      ["agent@ithub.test", "COMMENT", "<p>Can you send the FortiClient log?</p>", true, T0 + 600],
      [
        "agent@ithub.test",
        "COMMENT",
        "<p>Checked the tunnel: DPD timeout too short on the FortiGate.</p>",
        false,
        T0 + 1200,
      ],
      ["agent@ithub.test", "COMMENT", "<p>Raised the DPD timeout to 60 s. Fixed.</p>", true, T0 + 3600],
      [null, "SAVE", "<p>Status changed</p>", false, T0 + 3601],
    ],
  );
  add(
    {
      id: 1202,
      subject: "New starter laptop for Jordan",
      status: 5000,
      type: "SERVICE_REQUEST",
      priority: "MEDIUM",
      severity: "NONE",
      requester: "requester@ithub.test",
      assignee: "taylor.tech@ithub.test",
      created: T0 + 2 * DAY,
    },
    [
      ["requester@ithub.test", "DESCRIPTION", "<p>Jordan starts Monday and needs a laptop.</p>", true, T0 + 2 * DAY],
      ["taylor.tech@ithub.test", "COMMENT", "<p>Imaged and handed over.</p>", true, T0 + 3 * DAY],
    ],
  );
  add(
    {
      id: 1203,
      subject: "Printer jams in the scale house",
      status: 2000,
      type: "INCIDENT",
      priority: "LOW",
      severity: "MINOR",
      requester: "pat.former@ithub.test",
      assignee: "agent@ithub.test",
      created: T0 + 10 * DAY,
      cc: ["requester@ithub.test"],
    },
    [
      [
        "pat.former@ithub.test",
        "DESCRIPTION",
        "<p>The HP printer in the scale house jams on every second page.</p>",
        true,
        T0 + 10 * DAY,
      ],
      ["agent@ithub.test", "COMMENT", "<p>Ordered a new pickup roller.</p>", true, T0 + 10 * DAY + 3600],
    ],
  );
  add(
    {
      id: 1204,
      subject: "Alert: disk space low on FS01",
      status: 1000,
      type: "PROBLEM",
      priority: "NONE",
      severity: "CRITICAL",
      requester: null,
      assignee: null,
      created: T0 + 20 * DAY,
    },
    [[null, "DESCRIPTION", "<p>Disk C: on FS01 is below 5% free.</p>", false, T0 + 20 * DAY]],
  );
  add(
    {
      id: 1205,
      subject: "Quote for replacement monitors",
      status: 3000,
      type: "QUESTION",
      priority: "LOW",
      severity: "NONE",
      requester: "requester@ithub.test",
      assignee: "agent@ithub.test",
      created: T0 + 25 * DAY,
    },
    [
      ["requester@ithub.test", "DESCRIPTION", "<p>Can we get a quote for 4 monitors?</p>", true, T0 + 25 * DAY],
      ["agent@ithub.test", "COMMENT", "<p>Waiting on the vendor's quote.</p>", true, T0 + 25 * DAY + 600],
    ],
  );
}
reset();

const tokens = new Set();

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}
const json = (raw) => {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
};

function boardRow(t) {
  const requester = PEOPLE.find((p) => p.uid === t.requesterUid);
  const assignee = PEOPLE.find((p) => p.id === t.assignedAppUserId && p.userType === "TECHNICIAN");
  return {
    id: t.id,
    summary: t.subject,
    status: t.status.displayName,
    priority: t.priority,
    severity: t.severity,
    type: t.type,
    requester: requester ? `${requester.firstName} ${requester.lastName}` : null,
    assignedAppUser: assignee ? `${assignee.firstName} ${assignee.lastName}` : null,
    createTime: t.createTime,
    lastUpdated: t.updateTime,
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const path = url.pathname;
  const method = req.method ?? "GET";

  if (path === "/healthz") return send(res, 200, { ok: true });

  // ── test controls
  if (path === "/_test/reset" && method === "POST") {
    reset();
    tokens.clear();
    return send(res, 200, { ok: true });
  }
  if (path === "/_test/requests") return send(res, 200, state.requests);
  if (path === "/_test/throttle" && method === "POST") {
    state.throttle = Number(json(await readBody(req)).count ?? 1);
    return send(res, 200, { ok: true });
  }
  if (path === "/_test/ticket" && method === "POST") {
    const b = json(await readBody(req));
    const now = Date.now() / 1000;
    const existing = b.id ? state.tickets.get(Number(b.id)) : undefined;
    const id = existing?.id ?? Number(b.id ?? Math.max(0, ...state.tickets.keys()) + 1);
    const t = existing ?? {
      id,
      version: 0,
      clientId: 1,
      requesterUid: null,
      assignedAppUserId: null,
      status: { ...statusById(1000), parentId: null },
      type: "INCIDENT",
      priority: "NONE",
      severity: "NONE",
      tags: [],
      ccList: { uids: [], emails: [] },
      createTime: now,
      deleted: false,
    };
    if (b.subject !== undefined) t.subject = b.subject;
    if (b.status !== undefined)
      t.status = { ...statusById(Number(b.status)), parentId: statusById(Number(b.status)).parentId ?? null };
    for (const k of ["type", "priority", "severity", "createTime"]) if (b[k] !== undefined) t[k] = b[k];
    if (b.requester !== undefined) t.requesterUid = b.requester ? (person(b.requester)?.uid ?? null) : null;
    if (b.assignee !== undefined) t.assignedAppUserId = b.assignee ? (person(b.assignee)?.id ?? null) : null;
    t.version += 1;
    t.updateTime = now;
    state.tickets.set(id, t);
    if (!state.logs.has(id)) {
      state.logs.set(id, []);
      if (b.description) {
        state.logs.get(id).push({
          id: state.nextLogId++,
          appUserContactUid: t.requesterUid,
          type: "DESCRIPTION",
          body: b.description,
          htmlBody: `<p>${b.description}</p>`,
          publicEntry: true,
          system: false,
          createTime: t.createTime,
        });
      }
    }
    return send(res, 200, t);
  }
  if (path === "/_test/comment" && method === "POST") {
    const b = json(await readBody(req));
    const t = state.tickets.get(Number(b.ticketId));
    if (!t) return send(res, 404, { error: "no such ticket" });
    const author = b.author ? person(b.author) : undefined;
    const entry = {
      id: state.nextLogId++,
      appUserContactUid: author?.uid ?? null,
      appUserContactId: author?.id ?? null,
      appUserContactType: author?.userType ?? null,
      type: "COMMENT",
      body: b.body,
      htmlBody: b.htmlBody ?? `<p>${b.body}</p>`,
      publicEntry: b.publicEntry ?? true,
      system: false,
      createTime: Date.now() / 1000,
    };
    state.logs.get(t.id).push(entry);
    t.updateTime = entry.createTime;
    return send(res, 200, entry);
  }
  if (path === "/_test/delete" && method === "POST") {
    const b = json(await readBody(req));
    state.tickets.delete(Number(b.id));
    return send(res, 200, { ok: true });
  }

  // ── the token endpoint
  if (path === "/ws/oauth/token" && method === "POST") {
    const form = new URLSearchParams(await readBody(req));
    if (form.get("grant_type") !== "client_credentials") return send(res, 400, { error: "unsupported_grant_type" });
    if (form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) {
      return send(res, 401, { error: "invalid_client", error_description: "Client authentication failed" });
    }
    if (!(form.get("scope") ?? "").split(" ").includes("monitoring")) {
      return send(res, 400, { error: "invalid_scope", error_description: "The requested scope is invalid" });
    }
    const token = randomUUID();
    tokens.add(token);
    return send(res, 200, { access_token: token, token_type: "bearer", expires_in: 3600, scope: "monitoring" });
  }

  // ── the API
  if (!path.startsWith("/v2/")) return send(res, 404, { error: "not found" });
  const key = `${method} ${path.replace(/\/\d+/g, "/{id}")}`;
  state.requests[key] = (state.requests[key] ?? 0) + 1;
  const auth = req.headers.authorization ?? "";
  if (!tokens.has(auth.replace(/^Bearer /i, ""))) return send(res, 401, { error: "unauthorized" });
  if (state.throttle > 0) {
    state.throttle--;
    return send(res, 429, { error: "too many requests" }, { "retry-after": "1" });
  }

  if (path === "/v2/ticketing/statuses") return send(res, 200, STATUSES);
  if (path === "/v2/ticketing/trigger/boards") {
    const all = [...state.tickets.values()];
    return send(res, 200, [
      {
        id: 1,
        uid: randomUUID(),
        name: "All tickets",
        description: "Every ticket",
        system: true,
        ticketCount: all.length,
      },
      {
        id: 2,
        uid: randomUUID(),
        name: "Open tickets",
        system: true,
        ticketCount: all.filter((t) => t.status.statusId < 5000).length,
      },
    ]);
  }
  let m = path.match(/^\/v2\/ticketing\/trigger\/board\/(\d+)\/run$/);
  if (m && method === "POST") {
    const board = Number(m[1]);
    if (board !== 1 && board !== 2) return send(res, 404, { error: "board not found" });
    const b = json(await readBody(req));
    const size = Math.min(Number(b.pageSize ?? 50), 1000);
    const after = Number(b.lastCursorId ?? 0);
    const rows = [...state.tickets.values()]
      .filter((t) => board === 1 || t.status.statusId < 5000)
      .sort((x, y) => x.id - y.id)
      .filter((t) => t.id > after)
      .slice(0, size)
      .map(boardRow);
    return send(res, 200, {
      data: rows,
      metadata: { columns: Object.keys(boardRow({ status: {} })), lastCursorId: rows.at(-1)?.id ?? after },
    });
  }
  m = path.match(/^\/v2\/ticketing\/ticket\/(\d+)$/);
  if (m && method === "GET") {
    const t = state.tickets.get(Number(m[1]));
    if (!t) return send(res, 404, { resultCode: "TICKET_NOT_FOUND" });
    const { updateTime: _u, ...out } = t;
    return send(res, 200, out);
  }
  m = path.match(/^\/v2\/ticketing\/ticket\/(\d+)\/log-entry$/);
  if (m && method === "GET") {
    if (!state.tickets.has(Number(m[1]))) return send(res, 404, { resultCode: "TICKET_NOT_FOUND" });
    const size = Number(url.searchParams.get("pageSize") ?? 500);
    const anchor = Number(url.searchParams.get("anchorId") ?? 0);
    const list = (state.logs.get(Number(m[1])) ?? []).filter((e) => e.id > anchor).slice(0, size);
    return send(res, 200, list);
  }
  if (path === "/v2/ticketing/app-user-contact") {
    const size = Number(url.searchParams.get("pageSize") ?? 50);
    const anchor = Number(url.searchParams.get("anchorNaturalId") ?? 0);
    return send(res, 200, PEOPLE.filter((p) => Number(p.naturalId) > anchor).slice(0, size));
  }
  return send(res, 404, { error: "not found" });
});

server.listen(PORT, () => console.log(`NinjaOne stand-in on http://localhost:${PORT}`));
