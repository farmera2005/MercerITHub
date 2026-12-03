// The Cloudflare Tunnel connector (decision 44). Runs cloudflared with the tunnel token IT Hub
// writes to $TUNNEL_DIR/token (Admin → Remote access): starts it when a token appears, restarts it
// when the token changes, stops it when the token is removed, and retries with a growing pause
// when cloudflared stops. Every few seconds it writes $TUNNEL_DIR/status.json, which IT Hub shows.
//
// Plain Node, no dependencies. Never logs the token.
import { spawn, execFile } from "node:child_process";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

const DIR = process.env.TUNNEL_DIR || "/tunnel";
const BIN = process.env.CLOUDFLARED_BIN || "/usr/local/bin/cloudflared";
const METRICS = process.env.CLOUDFLARED_METRICS || "127.0.0.1:20241";
const POLL_MS = Number(process.env.TUNNEL_POLL_MS || 3000);
const STATUS_MS = Number(process.env.TUNNEL_STATUS_MS || 5000);
const STARTING_GRACE_MS = 30_000;
const MAX_BACKOFF_MS = 5 * 60_000;

/** Our own log lines, JSON like cloudflared's and IT Hub's. */
function log(level, msg, extra = {}) {
  process.stdout.write(
    `${JSON.stringify({ level, time: new Date().toISOString(), service: "tunnel", msg, ...extra })}\n`,
  );
}

/** A .mjs stand-in (tests) runs with this Node; the real binary runs as is. */
function command(args) {
  return BIN.endsWith(".mjs") ? [process.execPath, [BIN, ...args]] : [BIN, args];
}

const state = {
  token: "",
  child: undefined,
  startedAt: 0,
  failures: 0,
  retryAt: 0,
  lastError: undefined,
  status: { state: "off", connections: 0 },
  since: new Date().toISOString(),
  version: undefined,
  stopping: undefined,
};

const sentence = (s) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

function tunnelIdOf(token) {
  try {
    const json = JSON.parse(Buffer.from(token.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return typeof json.t === "string" ? json.t : undefined;
  } catch {
    return undefined;
  }
}

/** cloudflared's log lines go to our output as they are; its errors are kept for the status. */
function watchOutput(stream) {
  createInterface({ input: stream }).on("line", (line) => {
    if (!line.trim()) return;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      // A few messages (a malformed token, a bad flag) aren't JSON.
      entry = { level: "error", message: line.trim() };
    }
    if (typeof entry !== "object" || entry === null) return;
    process.stdout.write(`${JSON.stringify({ service: "cloudflared", ...entry })}\n`);
    const message = typeof entry.message === "string" ? entry.message : "";
    const isError = entry.level === "error" || entry.level === "fatal";
    // Skip cloudflared's multi-line troubleshooting hints; keep the error itself.
    if (isError && message && !/^\s|^Please try|^See '/.test(message)) {
      state.lastError = entry.error ? `${message}: ${entry.error}` : message;
    }
    if (entry.level === "info" && /Registered tunnel connection/i.test(message)) state.lastError = undefined;
  });
}

function start() {
  const [cmd, args] = command(["tunnel", "--no-autoupdate", "--output", "json", "--metrics", METRICS, "run"]);
  const child = spawn(cmd, args, {
    env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp", TUNNEL_TOKEN: state.token },
    stdio: ["ignore", "pipe", "pipe"],
  });
  state.child = child;
  state.startedAt = Date.now();
  state.lastError = undefined;
  watchOutput(child.stdout);
  watchOutput(child.stderr);
  log("info", "cloudflared started", { tunnelId: tunnelIdOf(state.token) });
  child.on("exit", (code, signal) => {
    if (state.child !== child) return;
    state.child = undefined;
    if (state.stopping) return;
    state.failures += 1;
    const pause = Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** (state.failures - 1));
    state.retryAt = Date.now() + pause;
    state.lastError ??= `cloudflared stopped (${signal ?? `exit code ${code}`}).`;
    log("warn", "cloudflared stopped; trying again", { code, signal, retryInSeconds: pause / 1000 });
    void writeStatus();
  });
  child.on("error", (err) => {
    state.lastError = `cloudflared couldn't start: ${err.message}`;
  });
}

async function stop() {
  const child = state.child;
  if (!child) return;
  state.stopping = true;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
  await exited;
  clearTimeout(timer);
  state.child = undefined;
  state.stopping = undefined;
  log("info", "cloudflared stopped");
}

async function readToken() {
  try {
    return (await readFile(join(DIR, "token"), "utf8")).trim();
  } catch {
    return "";
  }
}

async function tick() {
  const token = await readToken();
  if (token !== state.token) {
    await stop();
    log(
      "info",
      token ? (state.token ? "the tunnel token changed" : "a tunnel token was given") : "remote access is off",
    );
    state.token = token;
    state.failures = 0;
    state.retryAt = 0;
    state.lastError = undefined;
  }
  if (state.token && !state.child && Date.now() >= state.retryAt) start();
}

async function readiness() {
  try {
    const res = await fetch(`http://${METRICS}/ready`, { signal: AbortSignal.timeout(2_000) });
    const body = await res.json().catch(() => ({}));
    return { ready: res.ok, connections: Number(body.readyConnections ?? 0) };
  } catch {
    return { ready: false, connections: 0 };
  }
}

async function currentStatus() {
  if (!state.token) return { state: "off", connections: 0 };
  if (!state.child) {
    const wait = Math.max(0, Math.round((state.retryAt - Date.now()) / 1000));
    return {
      state: "failed",
      connections: 0,
      message: `${sentence(state.lastError ?? "cloudflared isn't running")}${wait ? ` Trying again in ${wait} s.` : ""}`,
    };
  }
  const r = await readiness();
  if (r.ready && r.connections > 0) {
    state.failures = 0;
    return { state: "connected", connections: r.connections };
  }
  if (Date.now() - state.startedAt < STARTING_GRACE_MS && !state.lastError)
    return { state: "starting", connections: 0 };
  return {
    state: "connecting",
    connections: 0,
    message: state.lastError ?? "Not connected to Cloudflare yet: outbound port 7844 (TCP and UDP) may be blocked.",
  };
}

async function writeStatus() {
  const s = await currentStatus();
  if (s.state !== state.status.state) {
    state.since = new Date().toISOString();
    log("info", `tunnel ${s.state}`, s.message ? { detail: s.message } : {});
  }
  state.status = s;
  const body = {
    ...s,
    since: state.since,
    at: new Date().toISOString(),
    version: state.version,
    tunnelId: state.token ? tunnelIdOf(state.token) : undefined,
  };
  const path = join(DIR, "status.json");
  try {
    await writeFile(`${path}.tmp`, `${JSON.stringify(body)}\n`, { mode: 0o644 });
    await rename(`${path}.tmp`, path);
  } catch (err) {
    log("error", "couldn't write the status file", { error: err.message, dir: DIR });
  }
}

function readVersion() {
  const [cmd, args] = command(["--version"]);
  execFile(cmd, args, { timeout: 10_000 }, (_err, stdout) => {
    state.version = /version (\S+)/.exec(String(stdout))?.[1];
  });
}

async function main() {
  log("info", "connector ready; waiting for a tunnel token from IT Hub", { dir: DIR });
  readVersion();
  let busy = false;
  const loop = async () => {
    if (busy) return;
    busy = true;
    try {
      await tick();
    } catch (err) {
      log("error", "connector loop failed", { error: err.message });
    } finally {
      busy = false;
    }
  };
  await loop();
  await writeStatus();
  setInterval(loop, POLL_MS);
  setInterval(() => void writeStatus(), STATUS_MS);
  for (const sig of ["SIGTERM", "SIGINT"]) {
    process.once(sig, async () => {
      await stop();
      process.exit(0);
    });
  }
}

await main();
