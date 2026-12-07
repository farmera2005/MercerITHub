// Local stand-in for Microsoft Teams and the Bot Framework (PLAN.md §13.1 K), for development and
// automated tests ONLY. Never deployed.
//
//   node docker/dev/teams/server.mjs     (TEAMS_PORT defaults to 4900)
//
// IT Hub trusts it only when TEAMS_CLOUD_URL points here (src/features/integrations/teams/cloud.ts).
// In Admin → Teams, enter the bot app ID b0b0b0b0-0000-4000-8000-000000000001 and the secret
// "teams-dev-secret" (or TEAMS_BOT_APP_ID / TEAMS_BOT_SECRET).
//
// It plays:
// - Entra's token endpoint for the bot (client credentials):  POST /login/{tenant}/oauth2/v2.0/token
// - the Bot Framework's signing keys:   GET /botframework/v1/.well-known/openidconfiguration and /keys
// - Teams' connector (the bot's serviceUrl is {base}/teams/): sending, updating and replying to
//   activities, the member lookup, a team's channels.
// - a Teams client, through the test controls below: it signs activities with its keys and posts
//   them to IT Hub's messaging endpoint (TEAMS_BOT_ENDPOINT, default http://localhost:3000/api/teams/messages).
//
// People are the Entra stand-in's (docker/dev/oidc/users.mjs): Teams ID "29:<oid>", their chat with
// the bot "a:chat-<oid>". guest@partner.test is a guest; outsider@other.test is in another tenant.
//
// Test controls (JSON bodies; `user` is an email):
//   POST /_test/reset                                   forget everything sent, installs, throttling
//   POST /_test/install        {user}                   the app is installed for the person
//   POST /_test/uninstall      {user}
//   POST /_test/install-team   {team, user?}            the app is added to a team ("IT Department", "Mercer Landmark")
//   POST /_test/remove-team    {team, user?}
//   POST /_test/message        {user, text, images?}    the person messages the bot; images: ["png" | "not-image" | "elsewhere"]
//   POST /_test/invoke         {user, value, replyToId?} a card button (adaptiveCard/action)
//   POST /_test/press          {user, verb, inputs?, title?, match?, messageId?}
//                                                       clicks the button with that verb on the bot's latest card that has
//                                                       one (or message messageId; `match`: the button's data has these),
//                                                       with the card's inputs as filled in
//                                                       plus `inputs`, as the Teams client does; the card IT Hub answers
//                                                       with replaces it (a new version of that message)
//   POST /_test/raw            {user, text, token}      token: "none" | "wrong-key" | "wrong-audience"
//   POST /_test/gone           {user}                   the bot was removed without IT Hub hearing (403s)
//   POST /_test/throttle       {count}                  the next connector calls get 429 (Retry-After: 1)
//   GET  /_test/sent?user=… | ?conversation=…            what the bot sent there (each with its versions)
//   GET  /_test/requests                                calls made to the connector, by route
//
// Teams' host page for IT Hub's tab: GET /tab?user=…[&sub=INC-000001][&token=none|wrong-scope|wrong-audience|wrong-key]
// frames TEAMS_TAB_URL (default http://localhost:3000/teams/tab) and answers TeamsJS, single sign-on
// included: a token for TEAMS_SSO_CLIENT_ID (default ithub-dev, the Entra stand-in's client), signed
// with the keys at /login/{tenant}/discovery/v2.0/keys.
//
// A small Teams client for trying the bot by hand: open the stand-in's address in a browser.
import { createServer } from "node:http";
import { generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { deflateSync } from "node:zlib";
import { TENANT_ID, USERS } from "../oidc/users.mjs";
import { chatPage, homePage, tabPage } from "./client.mjs";

const PORT = Number(process.env.TEAMS_PORT ?? 4900);
const BASE = (process.env.TEAMS_PUBLIC_URL ?? `http://localhost:${PORT}`).replace(/\/$/, "");
const BOT_APP_ID = process.env.TEAMS_BOT_APP_ID ?? "b0b0b0b0-0000-4000-8000-000000000001";
const BOT_SECRET = process.env.TEAMS_BOT_SECRET ?? "teams-dev-secret";
const BOT_ENDPOINT = process.env.TEAMS_BOT_ENDPOINT ?? "http://localhost:3000/api/teams/messages";
const SERVICE_URL = `${BASE}/teams/`;
/** IT Hub's tab (the app package's contentUrl) and Microsoft sign-in's client ID, which its tokens are for. */
const TAB_URL = process.env.TEAMS_TAB_URL ?? "http://localhost:3000/teams/tab";
const SSO_CLIENT_ID = process.env.TEAMS_SSO_CLIENT_ID ?? "ithub-dev";
const TEAMS_WEB_CLIENT_ID = "5e3ce6c0-2b1f-4285-8d4b-75ee78787346";
const ISSUER = `${BASE}/botframework`;
const BOT_ID = `28:${BOT_APP_ID}`;

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const wrongKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "teams-standin-1";

const TEAMS = [
  {
    id: "19:it-department@thread.tacv2",
    name: "IT Department",
    channels: [{ id: "19:it-department@thread.tacv2" }, { id: "19:it-alerts@thread.tacv2", name: "IT alerts" }],
  },
  {
    id: "19:mercer-landmark@thread.tacv2",
    name: "Mercer Landmark",
    channels: [
      { id: "19:mercer-landmark@thread.tacv2" },
      { id: "19:announcements@thread.tacv2", name: "Announcements" },
    ],
  },
];

// ─────────────────────────────────────────────── state
let sent = []; // { id, conversationId, replyToId?, versions: [activity], at, from: "bot" | "person", text? }
let gone = new Set(); // conversation IDs the bot was removed from
let throttle = 0;
let requests = {};
let seq = 0;
let files = new Map(); // attachment ID → { bytes, contentType }

function reset() {
  sent = [];
  gone = new Set();
  throttle = 0;
  requests = {};
  files = new Map();
}

/** A small grey PNG, as Teams would hand over a pasted screenshot. */
function makePng(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rows = Buffer.concat(
    Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0xb0)])),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const PNG = makePng(64, 40);

/** Attachments for a message with pasted pictures, as Teams sends them (plus the HTML version). */
function imageAttachments(kinds, text) {
  const out = [];
  let html = `<p>${String(text).replace(/</g, "&lt;")}</p>`;
  for (const kind of kinds ?? []) {
    const id = `att-${++seq}`;
    files.set(
      id,
      kind === "not-image"
        ? { bytes: Buffer.from("not a picture"), contentType: "image/png" }
        : { bytes: PNG, contentType: "image/png" },
    );
    // "elsewhere": an address on another host, which the bot must not send its token to.
    const base = kind === "elsewhere" ? `http://127.0.0.1:${PORT}/teams/` : SERVICE_URL;
    const contentUrl = `${base}v3/attachments/${id}/views/original`;
    out.push({ contentType: "image/*", contentUrl });
    html += `<p><img src="${contentUrl}" itemtype="http://schema.skype.com/AMSImage"></p>`;
  }
  if (out.length) out.push({ contentType: "text/html", content: html });
  return out;
}

// ─────────────────────────────────────────────── people
const person = (email) => {
  const u = USERS[email];
  if (!u) return null;
  const guest = !!u.acct;
  return {
    email,
    oid: u.oid,
    name: u.name,
    teamsId: `29:${u.oid}`,
    chat: `a:chat-${u.oid}`,
    tenantId: u.tid ?? TENANT_ID,
    guest,
    upn: guest ? `${email.replace("@", "_")}#EXT#@ithubtest.onmicrosoft.com` : email,
  };
};
const personByTeamsId = (id) =>
  Object.keys(USERS)
    .map(person)
    .find((p) => p.teamsId === id) ?? null;
const findTeam = (t) => TEAMS.find((x) => x.id === t || x.name.toLowerCase() === String(t).toLowerCase());

// ─────────────────────────────────────────────── tokens
const b64url = (b) => Buffer.from(b).toString("base64url");

function jwt(claims, key = keys.privateKey, kid = KID) {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const body = b64url(JSON.stringify(claims));
  const sig = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key);
  return `${head}.${body}.${b64url(sig)}`;
}

function readJwt(token) {
  const [h, b, s] = String(token).split(".");
  if (!h || !b || !s) return null;
  const ok = verify("RSA-SHA256", Buffer.from(`${h}.${b}`), keys.publicKey, Buffer.from(s, "base64url"));
  if (!ok) return null;
  const claims = JSON.parse(Buffer.from(b, "base64url").toString());
  return claims.exp * 1000 > Date.now() ? claims : null;
}

const now = () => Math.floor(Date.now() / 1000);

/**
 * Teams single sign-on for the tab: Entra's access token for the person, for Microsoft sign-in's
 * app with the access_as_user scope. kind: "ok" | "wrong-scope" | "wrong-audience" | "wrong-key".
 */
function ssoToken(p, kind = "ok") {
  const claims = {
    iss: `${BASE}/login/${p.tenantId}/v2.0`,
    aud: kind === "wrong-audience" ? "00000000-0000-4000-8000-0000000000ee" : SSO_CLIENT_ID,
    tid: p.tenantId,
    oid: p.oid,
    name: p.name,
    preferred_username: p.upn,
    scp: kind === "wrong-scope" ? "User.Read" : "access_as_user",
    azp: TEAMS_WEB_CLIENT_ID,
    ver: "2.0",
    iat: now(),
    nbf: now() - 60,
    exp: now() + 3600,
    ...(p.guest ? { acct: 1, idp: "https://sts.windows.net/99999999-8888-4777-8666-555555555555/" } : {}),
  };
  return jwt(claims, kind === "wrong-key" ? wrongKeys.privateKey : keys.privateKey);
}

/** What Teams' Bot Connector signs every activity to the bot with. */
function inboundToken(kind = "ok") {
  const claims = {
    iss: ISSUER,
    aud: kind === "wrong-audience" ? "00000000-0000-4000-8000-0000000000ff" : BOT_APP_ID,
    serviceurl: SERVICE_URL,
    nbf: now() - 60,
    iat: now() - 60,
    exp: now() + 3600,
  };
  return kind === "wrong-key" ? jwt(claims, wrongKeys.privateKey) : jwt(claims);
}

// ─────────────────────────────────────────────── activities to IT Hub
function baseActivity(p, conversation, extra = {}) {
  return {
    id: `act-${++seq}`,
    timestamp: new Date().toISOString(),
    localTimestamp: new Date().toISOString(),
    channelId: "msteams",
    serviceUrl: SERVICE_URL,
    from: { id: p.teamsId, name: p.name, aadObjectId: p.oid },
    conversation,
    recipient: { id: BOT_ID, name: "IT Hub" },
    locale: "en-US",
    channelData: { tenant: { id: p.tenantId } },
    ...extra,
  };
}

const personalConversation = (p) => ({ id: p.chat, conversationType: "personal", tenantId: p.tenantId });

function teamActivity(p, team, extra) {
  const a = baseActivity(p, { id: team.id, conversationType: "channel", isGroup: true, tenantId: p.tenantId }, extra);
  a.channelData = {
    ...a.channelData,
    team: { id: team.id, name: team.name },
    channel: { id: team.id },
    ...extra.channelData,
  };
  return a;
}

async function post(activity, token = "ok") {
  const headers = { "content-type": "application/json" };
  if (token !== "none") headers.authorization = `Bearer ${inboundToken(token)}`;
  const res = await fetch(BOT_ENDPOINT, { method: "POST", headers, body: JSON.stringify(activity) });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

// ─────────────────────────────────────────────── card buttons
const cardOf = (activity) =>
  activity?.attachments?.find((a) => a.contentType === "application/vnd.microsoft.card.adaptive")?.content ?? null;

/** Every Action.Execute and input in a card, nested ShowCards, containers and columns included. */
function walk(card, found = { actions: [], inputs: {} }) {
  const visit = (el) => {
    if (!el || typeof el !== "object") return;
    if (Array.isArray(el)) return el.forEach(visit);
    if (typeof el.type === "string" && el.type.startsWith("Input.") && el.id) found.inputs[el.id] = el.value ?? "";
    if (el.type === "Action.Execute") found.actions.push(el);
    if (el.type === "Action.ShowCard") visit(el.card);
    for (const key of ["body", "actions", "items", "columns", "card"]) if (el[key] && key !== "card") visit(el[key]);
  };
  visit(card);
  return found;
}

/** IT Hub's answer to a click: a card replaces the one clicked, as in Teams. */
function answered(p, messageId, r) {
  const msg = sent.find((m) => m.id === messageId && m.conversationId === p.chat);
  const body = r.body;
  if (msg && r.status === 200 && body?.type === "application/vnd.microsoft.card.adaptive")
    msg.versions.push({
      type: "message",
      attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: body.value }],
      fromInvoke: true,
    });
}

async function press(p, b) {
  const mine = sent.filter((m) => m.conversationId === p.chat && m.from === "bot");
  const match = (a) =>
    a.verb === b.verb &&
    (!b.title || a.title === b.title) &&
    Object.entries(b.match ?? {}).every(([k, v]) => a.data?.[k] === v);
  const msg = b.messageId
    ? mine.find((m) => m.id === b.messageId)
    : [...mine].reverse().find((m) => walk(cardOf(m.versions.at(-1))).actions.some(match));
  if (!msg) return { status: 404, body: { error: `No card with a "${b.verb}" button in ${p.email}'s chat` } };
  const found = walk(cardOf(msg.versions.at(-1)));
  const action = found.actions.find(match);
  if (!action) return { status: 404, body: { error: `That card has no "${b.verb}" button` } };
  const data = { ...found.inputs, ...(b.inputs ?? {}), ...(action.data ?? {}) };
  const r = await post(
    baseActivity(p, personalConversation(p), {
      type: "invoke",
      name: "adaptiveCard/action",
      replyToId: msg.id,
      value: { action: { type: "Action.Execute", verb: action.verb, data }, trigger: "manual" },
    }),
  );
  answered(p, msg.id, r);
  return { ...r, messageId: msg.id };
}

// ─────────────────────────────────────────────── HTTP
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString();
  if (!raw) return {};
  if ((req.headers["content-type"] ?? "").includes("application/x-www-form-urlencoded"))
    return Object.fromEntries(new URLSearchParams(raw));
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

function connectorAuth(req) {
  const h = req.headers.authorization ?? "";
  const claims = h.startsWith("Bearer ") ? readJwt(h.slice(7)) : null;
  return claims && claims.aud === "https://api.botframework.com" && claims.appid === BOT_APP_ID;
}

function count(route) {
  requests[route] = (requests[route] ?? 0) + 1;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, BASE);
  const path = url.pathname;
  try {
    if (path === "/healthz") return send(res, 200, { ok: true });
    if (req.method === "GET" && path === "/tab") {
      const p = person(url.searchParams.get("user"));
      if (!p) return send(res, 404, { error: "unknown user" });
      const kind = url.searchParams.get("token") ?? "ok";
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(
        tabPage(p.email, p.name, {
          contentUrl: TAB_URL,
          token: kind === "none" ? null : ssoToken(p, kind),
          sub: url.searchParams.get("sub"),
          context: {
            entityId: "ithub",
            tid: p.tenantId,
            userObjectId: p.oid,
            userPrincipalName: p.upn,
            loginHint: p.upn,
            locale: "en-us",
            theme: "default",
            hostClientType: "web",
            frameContext: "content",
          },
        }),
      );
    }
    if (req.method === "GET" && (path === "/" || path === "/chat")) {
      const p = path === "/chat" ? person(url.searchParams.get("user")) : null;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(p ? chatPage(p.email, p.name) : homePage(USERS));
    }

    // ── Bot Framework signing keys
    if (path === "/botframework/v1/.well-known/openidconfiguration")
      return send(res, 200, {
        issuer: ISSUER,
        jwks_uri: `${ISSUER}/v1/.well-known/keys`,
        id_token_signing_alg_values_supported: ["RS256"],
      });
    if (path === "/botframework/v1/.well-known/keys") {
      const jwk = keys.publicKey.export({ format: "jwk" });
      return send(res, 200, { keys: [{ ...jwk, kid: KID, use: "sig", alg: "RS256", endorsements: ["msteams"] }] });
    }

    // ── Entra: the keys its tokens are signed with (the tab's single sign-on is checked with them)
    if (/^\/login\/[^/]+\/discovery\/v2\.0\/keys$/.test(path)) {
      const jwk = keys.publicKey.export({ format: "jwk" });
      return send(res, 200, { keys: [{ ...jwk, kid: KID, use: "sig", alg: "RS256" }] });
    }

    // ── Entra: the bot's own token
    let m = /^\/login\/([^/]+)\/oauth2\/v2\.0\/token$/.exec(path);
    if (m && req.method === "POST") {
      const b = await readBody(req);
      if (m[1] !== TENANT_ID)
        return send(res, 400, {
          error: "invalid_request",
          error_description: `AADSTS90002: Tenant '${m[1]}' not found.`,
        });
      if (b.client_id !== BOT_APP_ID)
        return send(res, 400, {
          error: "unauthorized_client",
          error_description: `AADSTS700016: Application with identifier '${b.client_id}' was not found in the directory.`,
        });
      if (b.client_secret !== BOT_SECRET)
        return send(res, 401, {
          error: "invalid_client",
          error_description: "AADSTS7000215: Invalid client secret provided.",
        });
      if (b.grant_type !== "client_credentials") return send(res, 400, { error: "unsupported_grant_type" });
      const aud = String(b.scope ?? "").replace(/\/\.default$/, "");
      const token = jwt({
        iss: `${BASE}/login/${TENANT_ID}/v2.0`,
        aud,
        appid: BOT_APP_ID,
        tid: TENANT_ID,
        iat: now(),
        nbf: now(),
        exp: now() + 3600,
      });
      return send(res, 200, { token_type: "Bearer", expires_in: 3599, access_token: token });
    }

    // ── Teams' connector
    if (path.startsWith("/teams/v3/")) {
      if (!connectorAuth(req)) return send(res, 401, { error: { code: "Unauthorized", message: "Bad bot token" } });
      if (throttle > 0) {
        throttle--;
        count("429");
        return send(res, 429, { error: { code: "Throttled" } }, { "retry-after": "1" });
      }
      m = /^\/teams\/v3\/conversations\/([^/]+)\/activities(?:\/([^/]+))?$/.exec(path);
      if (m) {
        const conversationId = decodeURIComponent(m[1]);
        const activityId = m[2] ? decodeURIComponent(m[2]) : undefined;
        if (gone.has(conversationId))
          return send(res, 403, {
            error: { code: "BotNotInConversationRoster", message: "The bot is not part of the conversation roster." },
          });
        const activity = await readBody(req);
        if (req.method === "PUT" && activityId) {
          count("update");
          const msg = sent.find((s) => s.id === activityId && s.conversationId === conversationId);
          if (!msg) return send(res, 404, { error: { code: "ActivityNotFound" } });
          msg.versions.push(activity);
          return send(res, 200, { id: activityId });
        }
        if (req.method === "POST") {
          if (activity.type === "typing") {
            count("typing");
            return send(res, 201, { id: `typing-${++seq}` });
          }
          count(activityId ? "reply" : "create");
          const id = `msg-${++seq}`;
          sent.push({
            id,
            conversationId,
            replyToId: activityId,
            versions: [activity],
            at: new Date().toISOString(),
            from: "bot",
          });
          return send(res, 201, { id });
        }
      }
      m = /^\/teams\/v3\/attachments\/([^/]+)\/views\/original$/.exec(path);
      if (m && req.method === "GET") {
        count(req.headers.host === new URL(BASE).host ? "attachment" : "attachment-elsewhere");
        const f = files.get(decodeURIComponent(m[1]));
        if (!f) return send(res, 404, { error: { code: "NotFound" } });
        res.writeHead(200, { "content-type": f.contentType, "content-length": f.bytes.length });
        return res.end(f.bytes);
      }
      m = /^\/teams\/v3\/conversations\/([^/]+)\/members\/([^/]+)$/.exec(path);
      if (m && req.method === "GET") {
        count("member");
        const p = personByTeamsId(decodeURIComponent(m[2]));
        if (!p) return send(res, 404, { error: { code: "MemberNotFoundInConversation" } });
        const [givenName, ...rest] = p.name.split(" ");
        return send(res, 200, {
          id: p.teamsId,
          name: p.name,
          aadObjectId: p.oid,
          email: p.email,
          userPrincipalName: p.upn,
          givenName,
          surname: rest.join(" "),
          tenantId: p.tenantId,
          userRole: p.guest ? "guest" : "user",
        });
      }
      m = /^\/teams\/v3\/teams\/([^/]+)(\/conversations)?$/.exec(path);
      if (m && req.method === "GET") {
        const team = findTeam(decodeURIComponent(m[1]));
        if (!team) return send(res, 404, { error: { code: "NotFound" } });
        count(m[2] ? "channels" : "team");
        return m[2]
          ? send(res, 200, {
              conversations: team.channels.map((c) => ({ id: c.id, ...(c.name ? { name: c.name } : {}) })),
            })
          : send(res, 200, { id: team.id, name: team.name, aadGroupId: randomUUID() });
      }
      return send(res, 404, { error: { code: "NotFound" } });
    }

    // ── Test controls
    if (path === "/_test/reset" && req.method === "POST") {
      reset();
      return send(res, 200, { ok: true });
    }
    if (path === "/_test/requests") return send(res, 200, requests);
    if (path === "/_test/sent") {
      const p = url.searchParams.get("user") ? person(url.searchParams.get("user")) : null;
      const conversation = p?.chat ?? url.searchParams.get("conversation");
      const all = url.searchParams.get("all") === "1"; // the person's own messages too (the chat page)
      return send(
        res,
        200,
        sent.filter((s) => (!conversation || s.conversationId === conversation) && (all || s.from === "bot")),
      );
    }
    if (path === "/_test/throttle" && req.method === "POST") {
      throttle = Number((await readBody(req)).count ?? 1);
      return send(res, 200, { ok: true });
    }
    if (path.startsWith("/_test/") && req.method === "POST") {
      const b = await readBody(req);
      const p = person(b.user ?? "admin@ithub.test");
      if (!p) return send(res, 400, { error: `No such person: ${b.user}` });
      switch (path) {
        case "/_test/install": {
          gone.delete(p.chat);
          const install = await post(
            baseActivity(p, personalConversation(p), {
              type: "installationUpdate",
              action: "add",
              channelData: { tenant: { id: p.tenantId }, source: { name: "message" } },
            }),
          );
          const update = await post(
            baseActivity(p, personalConversation(p), { type: "conversationUpdate", membersAdded: [{ id: BOT_ID }] }),
          );
          return send(res, 200, { install, update });
        }
        case "/_test/uninstall":
          gone.add(p.chat);
          return send(
            res,
            200,
            await post(baseActivity(p, personalConversation(p), { type: "installationUpdate", action: "remove" })),
          );
        case "/_test/gone":
          gone.add(p.chat);
          return send(res, 200, { ok: true });
        case "/_test/install-team":
        case "/_test/remove-team": {
          const team = findTeam(b.team);
          if (!team) return send(res, 400, { error: `No such team: ${b.team}` });
          const add = path === "/_test/install-team";
          for (const c of team.channels) {
            if (add) gone.delete(c.id);
            else gone.add(c.id);
          }
          const install = await post(
            teamActivity(p, team, { type: "installationUpdate", action: add ? "add" : "remove", channelData: {} }),
          );
          const update = await post(
            teamActivity(p, team, {
              type: "conversationUpdate",
              [add ? "membersAdded" : "membersRemoved"]: [{ id: BOT_ID }],
              channelData: { eventType: add ? "teamMemberAdded" : "teamMemberRemoved" },
            }),
          );
          return send(res, 200, { install, update });
        }
        case "/_test/message": {
          const text = String(b.text ?? "");
          const attachments = imageAttachments(b.images, text);
          const a = baseActivity(p, personalConversation(p), {
            type: "message",
            text,
            textFormat: "plain",
            ...(attachments.length ? { attachments } : {}),
          });
          sent.push({ id: a.id, conversationId: p.chat, versions: [a], at: a.timestamp, from: "person" });
          return send(res, 200, await post(a));
        }
        case "/_test/press":
          return send(res, 200, await press(p, b));
        case "/_test/raw":
          return send(
            res,
            200,
            await post(
              baseActivity(p, personalConversation(p), { type: "message", text: String(b.text ?? "") }),
              b.token ?? "ok",
            ),
          );
        case "/_test/invoke": {
          const r = await post(
            baseActivity(p, personalConversation(p), {
              type: "invoke",
              name: "adaptiveCard/action",
              replyToId: b.replyToId,
              value: { action: { type: "Action.Execute", ...(b.value ?? {}) }, trigger: "manual" },
            }),
          );
          answered(p, b.replyToId, r);
          return send(res, 200, r);
        }
      }
    }
    return send(res, 404, { error: "not found" });
  } catch (err) {
    console.error(err);
    return send(res, 500, { error: String(err?.message ?? err) });
  }
});

server.listen(PORT, () => console.log(`Teams stand-in on ${BASE} (bot ${BOT_APP_ID}, messages to ${BOT_ENDPOINT})`));
