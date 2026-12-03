// Cloudflare Access stand-in for development and tests (decision 44). Serves a team's signing keys
// like https://<team>.cloudflareaccess.com/cdn-cgi/access/certs, and mints the tokens Cloudflare
// would put in Cf-Access-Jwt-Assertion. Point IT Hub at it with CLOUDFLARE_ACCESS_CERTS_URL.
//   POST /_test/token {team, aud, email?, expiresIn?, otherKey?} → {token}
// Never used in production. No dependencies.
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import http from "node:http";

const PORT = Number(process.env.CF_ACCESS_PORT || 4800);
const keyPair = () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid: randomUUID(), alg: "RS256", use: "sig" } };
};
const key = keyPair();
const other = keyPair(); // not published: tokens signed with it must be refused

const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

function sign(k, claims) {
  const head = b64({ alg: "RS256", kid: k.jwk.kid, typ: "JWT" });
  const body = b64(claims);
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(k.privateKey).toString("base64url");
  return `${head}.${body}.${sig}`;
}

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/healthz") return json(res, 200, { ok: true });
    if (url.pathname === "/cdn-cgi/access/certs") return json(res, 200, { keys: [key.jwk], public_certs: [] });
    if (url.pathname === "/_test/token" && req.method === "POST") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const b = raw ? JSON.parse(raw) : {};
        const now = Math.floor(Date.now() / 1000);
        const token = sign(b.otherKey ? other : key, {
          aud: [b.aud],
          email: b.email ?? "riley@ithub.test",
          exp: now + (b.expiresIn ?? 3600),
          iat: now,
          nbf: now,
          iss: `https://${b.team}`,
          type: "app",
          identity_nonce: randomUUID(),
          sub: randomUUID(),
          country: "US",
        });
        json(res, 200, { token });
      });
      return;
    }
    json(res, 404, { error: "not found" });
  })
  .listen(PORT, () => console.log(`Cloudflare Access stand-in on :${PORT}`));
