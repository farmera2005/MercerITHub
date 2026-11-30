// Local stand-in for Microsoft Entra ID, for development and automated tests ONLY.
// Issues OIDC tokens shaped like Entra's: tid, oid, acct (0 member / 1 guest), roles (app roles),
// preferred_username, email, name. Never deployed: it's only in the dev Compose profile.
//
//   node docker/dev/oidc/server.mjs        (OIDC_ISSUER defaults to http://localhost:4400)
//
// The login page lists the test users below; click one to sign in as them.
import { createServer } from "node:http";
import Provider from "oidc-provider";
import { TENANT_ID, USERS } from "./users.mjs";

const PORT = Number(process.env.OIDC_PORT ?? 4400);
const ISSUER = process.env.OIDC_ISSUER ?? `http://localhost:${PORT}`;
const CLIENT_ID = process.env.OIDC_CLIENT_ID ?? "ithub-dev";
const CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET ?? "ithub-dev-secret";
const REDIRECT_URIS = (
  process.env.OIDC_REDIRECT_URIS ??
  "http://localhost:3000/api/auth/callback/entra,https://localhost:8443/api/auth/callback/entra"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const provider = new Provider(ISSUER, {
  clients: [
    {
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uris: REDIRECT_URIS,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "client_secret_post",
    },
  ],
  pkce: { required: () => false },
  claims: {
    openid: ["sub", "oid", "tid", "acct", "roles"],
    profile: ["name", "preferred_username"],
    email: ["email"],
  },
  // Entra puts these claims in the ID token itself.
  conformIdTokenClaims: false,
  features: { devInteractions: { enabled: false } },
  cookies: { keys: ["ithub-dev-oidc-cookie-key"] },
  ttl: { Session: 8 * 3600, Grant: 8 * 3600 },
  interactions: { url: (_ctx, interaction) => `/interaction/${interaction.uid}` },
  async findAccount(_ctx, sub) {
    const entry = Object.entries(USERS).find(([, u]) => u.oid === sub);
    if (!entry) return undefined;
    const [email, u] = entry;
    return {
      accountId: sub,
      async claims() {
        return {
          sub,
          oid: u.oid,
          tid: u.tid ?? TENANT_ID,
          acct: u.acct ?? 0,
          roles: u.roles,
          name: u.name,
          preferred_username: email,
          email,
        };
      },
    };
  },
  // Skip the consent screen: grant everything our one client asks for.
  async loadExistingGrant(ctx) {
    const grantId = ctx.oidc.result?.consent?.grantId ?? ctx.oidc.session.grantIdFor(ctx.oidc.client.clientId);
    if (grantId) return ctx.oidc.provider.Grant.find(grantId);
    const grant = new ctx.oidc.provider.Grant({
      clientId: ctx.oidc.client.clientId,
      accountId: ctx.oidc.session.accountId,
    });
    grant.addOIDCScope("openid email profile");
    grant.addOIDCClaims(["oid", "tid", "acct", "roles", "name", "preferred_username", "email"]);
    await grant.save();
    return grant;
  },
});
provider.proxy = true;

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function loginPage(uid) {
  const rows = Object.entries(USERS)
    .map(([email, u]) => {
      const note = [
        u.roles.length ? u.roles.join(", ") : "no app roles",
        u.acct ? "guest" : "",
        u.tid ? "other tenant" : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return `<button name="login" value="${escape(email)}" data-testid="login-${escape(email)}">
        <strong>${escape(u.name)}</strong><span>${escape(email)}</span><em>${escape(note)}</em></button>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Entra stand-in · sign in</title>
<style>body{font:15px system-ui;max-width:520px;margin:40px auto;padding:0 16px;color:#222}
h1{font-size:20px}p{color:#666}form{display:grid;gap:8px}
button{display:grid;text-align:left;gap:2px;padding:10px 12px;border:1px solid #ccc;border-radius:8px;background:#fff;cursor:pointer}
button:hover{border-color:#2f7a4a;background:#f3faf5}span{color:#555}em{color:#888;font-size:13px}</style></head>
<body><h1>Entra ID stand-in (development only)</h1>
<p>Pick a test user. Tokens carry Entra-style claims: tid, oid, acct and app roles.</p>
<form method="post" action="/interaction/${escape(uid)}">${rows}</form></body></html>`;
}

async function readForm(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

const callback = provider.callback();

createServer(async (req, res) => {
  try {
    const match = /^\/interaction\/([^/?]+)/.exec(req.url ?? "");
    if (match) {
      const details = await provider.interactionDetails(req, res);
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(loginPage(details.uid));
        return;
      }
      const form = await readForm(req);
      const user = USERS[form.get("login") ?? ""];
      if (!user) {
        res.writeHead(400).end("unknown test user");
        return;
      }
      await provider.interactionFinished(
        req,
        res,
        { login: { accountId: user.oid } },
        { mergeWithLastSubmission: false },
      );
      return;
    }
    if (req.url === "/healthz") {
      res.writeHead(200).end("ok");
      return;
    }
    callback(req, res);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500).end("stand-in error");
  }
}).listen(PORT, () =>
  console.log(`Entra stand-in: ${ISSUER} (tenant ${TENANT_ID}); redirect URIs: ${REDIRECT_URIS.join(" ")}`),
);
