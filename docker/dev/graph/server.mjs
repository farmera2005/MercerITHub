// Local stand-in for the Microsoft Graph mail endpoints IT Hub uses, for development and automated
// tests ONLY (PLAN.md §10.1 proposal E). Never deployed.
//
//   node docker/dev/graph/server.mjs     (GRAPH_PORT defaults to 4500)
//
// Point the app at it with GRAPH_URL=http://localhost:4500 and ENTRA_LOGIN_URL=http://localhost:4500.
// It imitates: the client-credentials token, the Inbox delta query, messages, attachments, mail
// folders, move, sendMail (MIME) and user lookup. Only the mailboxes in GRAPH_MAILBOXES may be read
// (as Exchange's RBAC for Applications would allow); any other mailbox answers 403.
//
// Test controls:
//   POST /_test/deliver  {to?, from: {name, address}, subject, html?|text?, cc?, headers?, inReplyTo?,
//                         references?, attachments?: [{name, contentType, contentBytes, isInline, contentId}]}
//   GET  /_test/sent     mail sent through sendMail, parsed
//   GET  /_test/folders  folders and how many messages each holds
//   POST /_test/reset
//   POST /_test/signin-as {account}  who the next "Sign in to the mailbox" signs in as (default: login_hint)
//   POST /_test/revoke               refresh tokens stop working (as after a password change)
//
//   POST /_test/device-approve {account?, decline?}  finishes waiting "Set it up for me" sign-ins
//   GET  /_test/entra                     the apps, service principals, consents and role assignments
//
// "Set it up for me" (decision 43): the device code sign-in for Microsoft Graph Command Line Tools,
// and the Graph calls that register IT Hub's app (applications, service principals, admin consent,
// secrets, groups). Only accounts in GRAPH_ENTRA_ADMINS may change anything.
//
// Signing in to the mailbox (decision 42): /authorize signs in at once and sends the code back;
// the token endpoint takes the code (with PKCE) and refresh tokens. A signed-in account may use its
// own mailbox, and any of GRAPH_MAILBOXES if it's in GRAPH_FULL_ACCESS (Full Access in Exchange).
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { USERS } from "../oidc/users.mjs";

const PORT = Number(process.env.GRAPH_PORT ?? 4500);
const CLIENT_ID = process.env.OIDC_CLIENT_ID ?? "ithub-dev";
const CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET ?? "ithub-dev-secret";
const FULL_ACCESS = (process.env.GRAPH_FULL_ACCESS ?? "admin@ithub.test")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const GRAPH_CLI_ID = "14d82eec-204b-4c2f-b7e8-296a70dab67e";
const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";
const TENANT_ID = process.env.ENTRA_TENANT_ID ?? "11111111-2222-4333-8444-555555555555";
const ENTRA_ADMINS = (process.env.GRAPH_ENTRA_ADMINS ?? "admin@ithub.test")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
/** Stable ids for Graph's permissions, as Microsoft's are. */
const permId = (v) => {
  const h = createHash("sha256").update(v).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const GRAPH_SP = {
  id: "c0000000-0000-4000-8000-00000000a001",
  appId: GRAPH_APP_ID,
  appRoles: ["User.Read.All", "GroupMember.Read.All", "Mail.ReadWrite", "Application.ReadWrite.All"].map((value) => ({
    id: permId(`role:${value}`),
    value,
  })),
  oauth2PermissionScopes: [
    "openid",
    "profile",
    "email",
    "offline_access",
    "User.Read",
    "User.Read.All",
    "Mail.ReadWrite",
    "Mail.ReadWrite.Shared",
    "Mail.Send",
    "Mail.Send.Shared",
  ].map((value) => ({ id: permId(`scope:${value}`), value })),
};
const GROUPS = [
  { id: "d0000000-0000-4000-8000-000000000001", displayName: "IT Staff" },
  { id: "d0000000-0000-4000-8000-000000000002", displayName: "IT Admins" },
  { id: "d0000000-0000-4000-8000-000000000003", displayName: "IT Knowledge Managers" },
  { id: "d0000000-0000-4000-8000-000000000004", displayName: "Change Approvers" },
];
/** App registrations and consents (the stand-in's dev app is already registered). */
let entra;
function resetEntra() {
  entra = {
    devices: new Map(),
    apps: new Map([
      [
        "a0000000-0000-4000-8000-00000000d001",
        {
          id: "a0000000-0000-4000-8000-00000000d001",
          appId: CLIENT_ID,
          displayName: "IT Hub (stand-in)",
          web: { redirectUris: [] },
          appRoles: [],
          optionalClaims: null,
          requiredResourceAccess: [],
          tags: [],
          passwordCredentials: [],
        },
      ],
    ]),
    sps: [],
    assignments: [],
    grants: [],
  };
}
resetEntra();

/** Signing in: codes waiting to be swapped, live refresh tokens, and who signs in next. */
const signins = { codes: new Map(), refresh: new Map(), next: null };
const MAILBOXES = (process.env.GRAPH_MAILBOXES ?? "helpdesk@ithub.test")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

/** The directory: the Entra stand-in's users, plus the help desk mailbox and someone not in IT Hub yet. */
const DIRECTORY = [
  ...Object.entries(USERS).map(([mail, u]) => ({
    id: u.oid,
    displayName: u.name,
    mail,
    userPrincipalName: mail,
    accountEnabled: true,
    userType: u.acct ? "Guest" : "Member",
    jobTitle: null,
    department: null,
  })),
  {
    id: "b0000000-0000-4000-8000-000000000001",
    displayName: "Nina Newhire",
    mail: "nina@ithub.test",
    userPrincipalName: "nina@ithub.test",
    accountEnabled: true,
    userType: "Member",
    jobTitle: "Grain merchandiser",
    department: "Grain",
  },
  ...MAILBOXES.map((m, i) => ({
    id: `b0000000-0000-4000-8000-1000000000${String(i).padStart(2, "0")}`,
    displayName: "IT Help Desk",
    mail: m,
    userPrincipalName: m,
    accountEnabled: true,
    userType: "Member",
  })),
];

let seq = 0;
let state;
function reset() {
  state = { mailboxes: new Map(), sent: [] };
  resetEntra();
  signins.codes.clear();
  signins.refresh.clear();
  signins.next = null;
}
reset();

function mailbox(address) {
  const key = address.toLowerCase();
  if (!state.mailboxes.has(key)) {
    state.mailboxes.set(key, {
      folders: new Map([["inbox", { id: "inbox", displayName: "Inbox" }]]),
      messages: new Map(), // id → message (with folderId and seq)
    });
  }
  return state.mailboxes.get(key);
}

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const graphError = (res, status, code, message) => json(res, status, { error: { code, message } });

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

const recipient = (a) => ({ emailAddress: { name: a.name ?? a.address, address: a.address } });

/** Public view of a message, as Graph returns it. */
function view(m) {
  const { folderId: _f, seq: _s, attachments: _a, ...rest } = m;
  return rest;
}

// ─────────────────────────────────────────────── sendMail: a small MIME reader

function decodeWords(s) {
  return s.replace(/=\?UTF-8\?B\?([^?]+)\?=/gi, (_, b) => Buffer.from(b, "base64").toString("utf8"));
}

function parseMime(raw) {
  const [head, ...rest] = raw.split("\r\n\r\n");
  const headers = {};
  for (const line of head.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
  }
  const body = rest.join("\r\n\r\n");
  const parts = {};
  const boundary = /boundary="([^"]+)"/.exec(headers["content-type"] ?? "")?.[1];
  if (boundary) {
    for (const part of body.split(`--${boundary}`)) {
      const [ph, ...pb] = part.replace(/^\r\n/, "").split("\r\n\r\n");
      const type = /content-type:\s*([^;\r\n]+)/i.exec(ph)?.[1]?.trim();
      if (!type) continue;
      const content = pb.join("\r\n\r\n").replace(/\r\n$/, "");
      parts[type] = /base64/i.test(ph) ? Buffer.from(content.replace(/\s+/g, ""), "base64").toString("utf8") : content;
    }
  }
  const list = (v) =>
    (v ?? "")
      .split(",")
      .map((s) => /<([^>]+)>/.exec(s)?.[1] ?? s.trim())
      .filter(Boolean);
  return {
    headers,
    subject: decodeWords(headers.subject ?? ""),
    from: list(headers.from)[0],
    to: list(headers.to),
    cc: list(headers.cc),
    messageId: headers["message-id"],
    inReplyTo: headers["in-reply-to"] ?? null,
    references: headers.references ?? null,
    html: parts["text/html"] ?? null,
    text: parts["text/plain"] ?? null,
  };
}

// ─────────────────────────────────────────────── Requests

/** Graph as an Entra admin signed in through the device code. */
async function entraAdmin(req, res, url, p, account) {
  const filter = url.searchParams.get("$filter") ?? "";
  const write = req.method !== "GET";
  if (write && !ENTRA_ADMINS.includes(account)) {
    return graphError(res, 403, "Authorization_RequestDenied", "Insufficient privileges to complete the operation.");
  }
  const body = write ? JSON.parse((await readBody(req)) || "{}") : null;
  const noContent = () => {
    res.writeHead(204);
    res.end();
  };
  if (p === "/me") {
    const u = DIRECTORY.find((x) => x.mail === account) ?? {
      id: randomUUID(),
      mail: account,
      userPrincipalName: account,
    };
    return json(res, 200, u);
  }
  if (p === "/organization") return json(res, 200, { value: [{ id: TENANT_ID }] });
  if (p === "/groups") {
    const q = /displayName:([^"]*)/.exec(url.searchParams.get("$search") ?? "")?.[1]?.toLowerCase() ?? "";
    return json(res, 200, { value: GROUPS.filter((g) => g.displayName.toLowerCase().includes(q)) });
  }
  let m = /^\/servicePrincipals\(appId='([^']+)'\)$/.exec(p);
  if (m) {
    if (m[1] === GRAPH_APP_ID) return json(res, 200, GRAPH_SP);
    const sp = entra.sps.find((x) => x.appId === m[1]);
    return sp ? json(res, 200, sp) : graphError(res, 404, "Request_ResourceNotFound", "Not found");
  }
  if (p === "/servicePrincipals" && req.method === "POST") {
    if (![...entra.apps.values()].some((a) => a.appId === body.appId)) {
      return graphError(
        res,
        400,
        "Request_BadRequest",
        "The appId of the service principal does not reference a valid application object.",
      );
    }
    const sp = { id: randomUUID(), appId: body.appId };
    entra.sps.push(sp);
    return json(res, 201, sp);
  }
  m = /^\/servicePrincipals\/([^/]+)\/(appRoleAssignments|appRoleAssignedTo)$/.exec(p);
  if (m) {
    if (req.method === "POST") {
      const a = {
        id: randomUUID(),
        principalId: body.principalId,
        resourceId: body.resourceId,
        appRoleId: body.appRoleId,
      };
      entra.assignments.push(a);
      return json(res, 201, a);
    }
    const value =
      m[2] === "appRoleAssignments"
        ? entra.assignments.filter((a) => a.principalId === m[1])
        : entra.assignments.filter((a) => a.resourceId === m[1]);
    return json(res, 200, { value });
  }
  m = /^\/applications\(appId='([^']+)'\)$/.exec(p);
  if (m) {
    const app = [...entra.apps.values()].find((a) => a.appId === m[1]);
    return app ? json(res, 200, app) : graphError(res, 404, "Request_ResourceNotFound", "Not found");
  }
  if (p === "/applications" && req.method === "GET") {
    const tag = /eq '([^']+)'/.exec(filter)?.[1];
    return json(res, 200, { value: [...entra.apps.values()].filter((a) => !tag || (a.tags ?? []).includes(tag)) });
  }
  if (p === "/applications" && req.method === "POST") {
    const app = { passwordCredentials: [], ...body, id: randomUUID(), appId: randomUUID() };
    entra.apps.set(app.id, app);
    return json(res, 201, app);
  }
  m = /^\/applications\/([^/]+)(\/(addPassword|removePassword))?$/.exec(p);
  if (m) {
    const app = entra.apps.get(m[1]);
    if (!app) return graphError(res, 404, "Request_ResourceNotFound", "Not found");
    if (m[3] === "addPassword") {
      const cred = {
        keyId: randomUUID(),
        secretText: `standin-secret-${randomUUID()}`,
        displayName: body.passwordCredential?.displayName ?? null,
        endDateTime: body.passwordCredential?.endDateTime ?? new Date(Date.now() + 730 * 86_400_000).toISOString(),
      };
      app.passwordCredentials.push({ keyId: cred.keyId, displayName: cred.displayName, endDateTime: cred.endDateTime });
      return json(res, 200, cred);
    }
    if (m[3] === "removePassword") {
      app.passwordCredentials = app.passwordCredentials.filter((c) => c.keyId !== body.keyId);
      return noContent();
    }
    if (req.method === "PATCH") {
      // As Entra: a pre-authorization only for a scope the app already has (not one in this PATCH).
      const scopeIds = new Set((app.api?.oauth2PermissionScopes ?? []).map((x) => x.id));
      const missing = (body.api?.preAuthorizedApplications ?? [])
        .flatMap((p) => p.delegatedPermissionIds ?? [])
        .filter((id) => !scopeIds.has(id));
      if (missing.length)
        return graphError(
          res,
          400,
          "Request_BadRequest",
          `Property preAuthorizedApplications references permissions that don't exist: ${missing.join(", ")}`,
        );
      const { api, ...rest } = body;
      Object.assign(app, rest);
      if (api) app.api = { ...(app.api ?? {}), ...api };
      return noContent();
    }
    return json(res, 200, app);
  }
  if (p === "/oauth2PermissionGrants" && req.method === "GET") {
    const clientId = /clientId eq '([^']+)'/.exec(filter)?.[1];
    return json(res, 200, {
      value: entra.grants.filter((g) => (!clientId || g.clientId === clientId) && g.consentType === "AllPrincipals"),
    });
  }
  if (p === "/oauth2PermissionGrants" && req.method === "POST") {
    const g = { id: randomUUID(), ...body };
    entra.grants.push(g);
    return json(res, 201, g);
  }
  m = /^\/oauth2PermissionGrants\/([^/]+)$/.exec(p);
  if (m && req.method === "PATCH") {
    const g = entra.grants.find((x) => x.id === m[1]);
    if (!g) return graphError(res, 404, "Request_ResourceNotFound", "Not found");
    Object.assign(g, body);
    return noContent();
  }
  return graphError(res, 404, "NotFound", `The stand-in doesn't know ${req.method} ${p}`);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = decodeURIComponent(url.pathname).replace(/%27/g, "'");
  try {
    if (path === "/healthz") return json(res, 200, { ok: true });

    // ── Test controls
    if (path === "/_test/reset" && req.method === "POST") {
      reset();
      return json(res, 200, { ok: true });
    }
    if (path === "/_test/sent") return json(res, 200, state.sent);
    if (path === "/_test/signin-as" && req.method === "POST") {
      signins.next = JSON.parse(await readBody(req)).account?.toLowerCase() ?? null;
      return json(res, 200, { ok: true });
    }
    if (path === "/_test/device-approve" && req.method === "POST") {
      const b = JSON.parse((await readBody(req)) || "{}");
      for (const d of entra.devices.values()) {
        if (d.account || d.declined) continue;
        if (b.decline) d.declined = true;
        else d.account = (b.account ?? "admin@ithub.test").toLowerCase();
      }
      return json(res, 200, { ok: true });
    }
    if (path === "/_test/entra") {
      return json(res, 200, {
        apps: [...entra.apps.values()],
        sps: entra.sps,
        assignments: entra.assignments,
        grants: entra.grants,
      });
    }
    if (path === "/_test/revoke" && req.method === "POST") {
      signins.refresh.clear();
      return json(res, 200, { ok: true });
    }
    if (path === "/_test/folders") {
      const out = {};
      for (const [address, mb] of state.mailboxes) {
        out[address] = [...mb.folders.values()].map((f) => ({
          displayName: f.displayName,
          count: [...mb.messages.values()].filter((m) => m.folderId === f.id).length,
        }));
      }
      return json(res, 200, out);
    }
    if (path === "/_test/deliver" && req.method === "POST") {
      const b = JSON.parse(await readBody(req));
      const to = b.to ?? MAILBOXES[0];
      const mb = mailbox(to);
      const internetMessageId = `<${randomUUID()}@standin.example>`;
      const inReplyTo = b.inReplyTo ?? null;
      // Replies keep the conversation of what they answer (as Exchange does).
      const answered = inReplyTo
        ? [...state.sent, ...[...mb.messages.values()]].find(
            (m) => m.messageId === inReplyTo || m.internetMessageId === inReplyTo,
          )
        : null;
      const headers = [
        { name: "Message-ID", value: internetMessageId },
        ...(inReplyTo ? [{ name: "In-Reply-To", value: inReplyTo }] : []),
        ...(b.references ? [{ name: "References", value: b.references }] : []),
        ...(b.headers ?? []),
      ];
      const m = {
        id: `AAMk-${randomUUID()}`,
        subject: b.subject ?? "",
        from: recipient(b.from),
        sender: recipient(b.from),
        toRecipients: [recipient({ address: to })],
        ccRecipients: (b.cc ?? []).map((address) => recipient({ address })),
        body: b.html ? { contentType: "html", content: b.html } : { contentType: "text", content: b.text ?? "" },
        internetMessageId,
        internetMessageHeaders: headers,
        conversationId: b.conversationId ?? answered?.conversationId ?? `conv-${randomUUID()}`,
        receivedDateTime: new Date().toISOString(),
        hasAttachments: !!b.attachments?.length,
        attachments: (b.attachments ?? []).map((a) => ({
          "@odata.type": "#microsoft.graph.fileAttachment",
          id: randomUUID(),
          name: a.name,
          contentType: a.contentType ?? "application/octet-stream",
          size: Buffer.from(a.contentBytes, "base64").length,
          isInline: !!a.isInline,
          contentId: a.contentId ?? null,
          contentBytes: a.contentBytes,
        })),
        folderId: "inbox",
        seq: ++seq,
      };
      mb.messages.set(m.id, m);
      return json(res, 201, { id: m.id, internetMessageId, conversationId: m.conversationId });
    }

    // ── Signing in to the mailbox: Microsoft's sign-in page, here signing in at once
    if (/^\/[^/]+\/oauth2\/v2\.0\/authorize$/.test(path)) {
      const q = url.searchParams;
      if (q.get("client_id") !== CLIENT_ID) return json(res, 400, { error: "unauthorized_client" });
      const account = (signins.next ?? q.get("login_hint") ?? MAILBOXES[0]).toLowerCase();
      signins.next = null;
      const code = `code-${randomUUID()}`;
      signins.codes.set(code, {
        account,
        challenge: q.get("code_challenge"),
        redirectUri: q.get("redirect_uri"),
      });
      const back = new URL(q.get("redirect_uri"));
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state") ?? "");
      res.writeHead(302, { location: back.href });
      return res.end();
    }

    // ── "Set it up for me": the device code sign-in (Graph Command Line Tools, a public client)
    if (/^\/[^/]+\/oauth2\/v2\.0\/devicecode$/.test(path) && req.method === "POST") {
      const form = new URLSearchParams(await readBody(req));
      if (form.get("client_id") !== GRAPH_CLI_ID) return json(res, 400, { error: "unauthorized_client" });
      const deviceCode = `dc-${randomUUID()}`;
      const userCode = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
      entra.devices.set(deviceCode, { userCode, account: null, declined: false });
      return json(res, 200, {
        device_code: deviceCode,
        user_code: userCode,
        verification_uri: "https://microsoft.com/devicelogin",
        expires_in: 900,
        interval: 1,
        message: `To sign in, use a web browser to open https://microsoft.com/devicelogin and enter the code ${userCode}.`,
      });
    }

    // ── Token: client credentials (the app), or a signed-in account (code, refresh token)
    if (/^\/[^/]+\/oauth2\/v2\.0\/token$/.test(path) && req.method === "POST") {
      const form = new URLSearchParams(await readBody(req));
      if (form.get("client_id") === GRAPH_CLI_ID) {
        const d = entra.devices.get(form.get("device_code"));
        if (!d) return json(res, 400, { error: "expired_token", error_description: "AADSTS70019: The code expired." });
        if (d.declined) return json(res, 400, { error: "authorization_declined" });
        if (!d.account) {
          return json(res, 400, {
            error: "authorization_pending",
            error_description: "AADSTS70016: OAuth 2.0 device flow error. Authorization is pending.",
          });
        }
        entra.devices.delete(form.get("device_code"));
        return json(res, 200, {
          access_token: `graph-standin-admin:${d.account}`,
          token_type: "Bearer",
          expires_in: 3600,
        });
      }
      if (form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) {
        return json(res, 401, { error: "invalid_client" });
      }
      const grant = form.get("grant_type");
      const issue = (account) => {
        const refresh = `rt-${randomUUID()}`;
        signins.refresh.set(refresh, account);
        return json(res, 200, {
          access_token: `graph-standin-user:${account}`,
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: refresh,
          scope: form.get("scope") ?? "",
        });
      };
      if (grant === "authorization_code") {
        const c = signins.codes.get(form.get("code"));
        signins.codes.delete(form.get("code"));
        const verifier = form.get("code_verifier") ?? "";
        if (
          !c ||
          c.redirectUri !== form.get("redirect_uri") ||
          createHash("sha256").update(verifier).digest("base64url") !== c.challenge
        ) {
          return json(res, 400, { error: "invalid_grant", error_description: "AADSTS70008: The code is invalid." });
        }
        return issue(c.account);
      }
      if (grant === "refresh_token") {
        const account = signins.refresh.get(form.get("refresh_token"));
        if (!account) {
          return json(res, 400, {
            error: "invalid_grant",
            error_description: "AADSTS50173: The provided grant has expired due to it being revoked.",
          });
        }
        return issue(account);
      }
      return json(res, 200, { access_token: "graph-standin-token", token_type: "Bearer", expires_in: 3600 });
    }

    if (!path.startsWith("/v1.0/")) return graphError(res, 404, "NotFound", "Not found");
    const auth = req.headers.authorization ?? "";
    const signedIn = auth.startsWith("Bearer graph-standin-user:")
      ? auth.slice("Bearer graph-standin-user:".length)
      : null;
    const admin = auth.startsWith("Bearer graph-standin-admin:")
      ? auth.slice("Bearer graph-standin-admin:".length)
      : null;
    if (auth !== "Bearer graph-standin-token" && !signedIn && !admin) {
      return graphError(res, 401, "InvalidAuthenticationToken", "Access token is empty or invalid.");
    }
    const p = path.slice("/v1.0".length);

    // ── The admin from "Set it up for me": app registrations, consent, groups
    if (admin) return entraAdmin(req, res, url, p, admin);

    // ── A signed-in account: itself
    if (signedIn && p === "/me") {
      const u = DIRECTORY.find((x) => x.mail === signedIn) ?? {
        id: randomUUID(),
        displayName: signedIn,
        mail: signedIn,
        userPrincipalName: signedIn,
      };
      return json(res, 200, u);
    }
    // Listing every user is the app's directory sync; a signed-in account may look one up (User.Read.All).
    if (signedIn && p === "/users") {
      return graphError(res, 403, "Authorization_RequestDenied", "Insufficient privileges to complete the operation.");
    }

    // ── Directory
    if (p === "/users") {
      return json(res, 200, { value: DIRECTORY.map((u) => ({ id: u.id, mail: u.mail })) });
    }
    let m = /^\/users\/([^/]+)$/.exec(p);
    if (m) {
      const u = DIRECTORY.find((x) => x.mail === m[1].toLowerCase() || x.id === m[1]);
      return u ? json(res, 200, u) : graphError(res, 404, "Request_ResourceNotFound", "User not found");
    }

    // ── Mailboxes: only the ones the app is scoped to
    m = /^\/users\/([^/]+)\/(.+)$/.exec(p);
    if (!m) return graphError(res, 404, "NotFound", "Not found");
    const address = m[1].toLowerCase();
    const rest = m[2];
    if (!DIRECTORY.some((u) => u.mail === address)) {
      return graphError(res, 404, "ErrorInvalidUser", "The requested user is invalid.");
    }
    if (!MAILBOXES.includes(address) || (signedIn && signedIn !== address && !FULL_ACCESS.includes(signedIn))) {
      return graphError(res, 403, "ErrorAccessDenied", "Access is denied. Check credentials and try again.");
    }
    const mb = mailbox(address);

    if (/^mailFolders\('?inbox'?\)\/messages\/delta$/.test(rest)) {
      const token = url.searchParams.get("$deltatoken");
      let after = 0;
      let since = 0;
      if (token) after = Number(token);
      else {
        const f = /receivedDateTime ge (\S+)/.exec(url.searchParams.get("$filter") ?? "");
        if (f) since = Date.parse(f[1]);
      }
      const value = [...mb.messages.values()]
        .filter((x) => x.folderId === "inbox" && x.seq > after && Date.parse(x.receivedDateTime) >= since)
        .map((x) => ({ id: x.id, receivedDateTime: x.receivedDateTime }));
      return json(res, 200, {
        value,
        "@odata.deltaLink": `http://localhost:${PORT}/v1.0/users/${address}/mailFolders('inbox')/messages/delta?$deltatoken=${seq}`,
      });
    }
    if (/^mailFolders\('?inbox'?\)$/.test(rest) || rest === "mailFolders/inbox") return json(res, 200, { id: "inbox" });
    if (rest === "mailFolders" && req.method === "GET") {
      const name = /displayName eq '(.+)'/.exec(url.searchParams.get("$filter") ?? "")?.[1]?.replace(/''/g, "'");
      return json(res, 200, {
        value: [...mb.folders.values()].filter((f) => !name || f.displayName === name),
      });
    }
    if (rest === "mailFolders" && req.method === "POST") {
      const { displayName } = JSON.parse(await readBody(req));
      const f = { id: `folder-${randomUUID()}`, displayName };
      mb.folders.set(f.id, f);
      return json(res, 201, f);
    }
    if (rest === "sendMail" && req.method === "POST") {
      const raw = Buffer.from(await readBody(req), "base64").toString("utf8");
      const parsed = parseMime(raw);
      const original = parsed.inReplyTo
        ? [...mb.messages.values(), ...state.sent].find(
            (x) => x.internetMessageId === parsed.inReplyTo || x.messageId === parsed.inReplyTo,
          )
        : null;
      state.sent.push({
        mailbox: address,
        ...parsed,
        conversationId: original?.conversationId ?? `conv-${randomUUID()}`,
        sentAt: new Date().toISOString(),
      });
      res.writeHead(202);
      return res.end();
    }
    m = /^messages\/([^/]+)(\/attachments|\/move)?$/.exec(rest);
    if (m) {
      const msg = mb.messages.get(m[1]);
      if (!msg) return graphError(res, 404, "ErrorItemNotFound", "The specified object was not found in the store.");
      if (m[2] === "/attachments") return json(res, 200, { value: msg.attachments });
      if (m[2] === "/move" && req.method === "POST") {
        const { destinationId } = JSON.parse(await readBody(req));
        if (!mb.folders.has(destinationId)) return graphError(res, 404, "ErrorItemNotFound", "Folder not found.");
        // A moved message gets a new id, as in Exchange.
        mb.messages.delete(msg.id);
        const moved = { ...msg, id: `AAMk-${randomUUID()}`, folderId: destinationId };
        mb.messages.set(moved.id, moved);
        return json(res, 201, view(moved));
      }
      return json(res, 200, view(msg));
    }
    return graphError(res, 404, "NotFound", `No stand-in for ${req.method} ${p}`);
  } catch (err) {
    return graphError(res, 500, "InternalServerError", String(err));
  }
});

server.listen(PORT, () =>
  console.log(`Graph mail stand-in on http://localhost:${PORT} (mailboxes: ${MAILBOXES.join(", ")})`),
);
