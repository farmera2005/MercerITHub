// A stand-in for cloudflared in the connector's tests (docker/tunnel/supervisor.mjs): it "connects"
// for any token whose secret isn't "bad-secret…", serves /ready on the metrics address, and logs
// JSON like the real one. A token that isn't base64 JSON is rejected the way cloudflared does.
import http from "node:http";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("cloudflared version 2026.11.1 (built 2026-11-17-15:16 UTC)");
  process.exit(0);
}
const log = (level, message, extra = {}) =>
  process.stderr.write(`${JSON.stringify({ level, message, time: new Date().toISOString(), ...extra })}\n`);

let token;
try {
  token = JSON.parse(Buffer.from(process.env.TUNNEL_TOKEN ?? "", "base64").toString("utf8"));
} catch {
  console.error("Provided Tunnel token is not valid.");
  process.exit(1);
}
log("info", "Starting tunnel", { tunnelID: token.t });
if (String(token.s).startsWith("bad-secret")) {
  log("error", "Register tunnel error from server side", {
    error: "Unauthorized: Invalid tunnel secret",
    connIndex: 0,
  });
  setTimeout(() => process.exit(1), 200);
} else {
  const [host, port] = args[args.indexOf("--metrics") + 1].split(":");
  let ready = 0;
  http
    .createServer((req, res) => {
      if (req.url !== "/ready") return res.writeHead(404).end();
      res.writeHead(ready ? 200 : 503, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: ready ? 200 : 503, readyConnections: ready, connectorId: "fake" }));
    })
    .listen(Number(port), host);
  setTimeout(() => {
    ready = 4;
    for (let i = 0; i < 4; i++) log("info", "Registered tunnel connection", { connIndex: i, location: "iad0" + i });
  }, 300);
  process.on("SIGTERM", () => {
    log("info", "Initiating graceful shutdown due to signal terminated ...");
    process.exit(0);
  });
}
