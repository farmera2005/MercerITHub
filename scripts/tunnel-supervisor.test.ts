import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * The Cloudflare Tunnel connector's supervisor (docker/tunnel/supervisor.mjs, decision 44), with a
 * stand-in cloudflared: it follows the token file IT Hub writes and reports what cloudflared does.
 */
const tokenFor = (s: string) =>
  Buffer.from(
    JSON.stringify({ a: "0123456789abcdef0123456789abcdef", t: "11111111-2222-4333-8444-555555555555", s }),
  ).toString("base64");

let proc: ChildProcess | undefined;
let dir: string;
let out = "";

function run(port: number) {
  dir = mkdtempSync(join(tmpdir(), "ithub-tunnel-"));
  out = "";
  const child = spawn(process.execPath, ["docker/tunnel/supervisor.mjs"], {
    env: {
      ...process.env,
      TUNNEL_DIR: dir,
      CLOUDFLARED_BIN: join(process.cwd(), "tests/fake-cloudflared.mjs"),
      CLOUDFLARED_METRICS: `127.0.0.1:${port}`,
      TUNNEL_POLL_MS: "100",
      TUNNEL_STATUS_MS: "100",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d: Buffer) => (out += d.toString()));
  child.stderr.on("data", (d: Buffer) => (out += d.toString()));
  proc = child;
}

type Status = { state: string; connections: number; message?: string; at: string; version?: string; tunnelId?: string };
const status = (): Status | undefined => {
  try {
    return JSON.parse(readFileSync(join(dir, "status.json"), "utf8")) as Status;
  } catch {
    return undefined;
  }
};

async function until(check: (s: Status) => boolean, ms = 10_000): Promise<Status> {
  const end = Date.now() + ms;
  for (;;) {
    const s = status();
    if (s && check(s)) return s;
    if (Date.now() > end) throw new Error(`status never matched; last: ${JSON.stringify(s)}\n${out}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

afterEach(() => {
  proc?.kill("SIGTERM");
  proc = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("the Cloudflare Tunnel connector", () => {
  it("waits for a token, connects with it, and stops when it's removed", async () => {
    run(24561);
    expect((await until((s) => s.state === "off")).connections).toBe(0);
    const token = tokenFor("c2VjcmV0LXNlY3JldC1zZWNyZXQ=");
    writeFileSync(join(dir, "token"), `${token}\n`);
    const up = await until((s) => s.state === "connected");
    expect(up).toMatchObject({ connections: 4, tunnelId: "11111111-2222-4333-8444-555555555555" });
    expect(up.version).toBe("2026.11.1");
    rmSync(join(dir, "token"));
    await until((s) => s.state === "off");
    expect(out).toContain("remote access is off");
    expect(out).not.toContain(token); // never logged
  }, 20_000);

  it("reports why cloudflared stopped, and restarts it with a new token", async () => {
    run(24562);
    writeFileSync(join(dir, "token"), tokenFor("bad-secret-0123456789"));
    const failed = await until((s) => s.state === "failed");
    expect(failed.message).toMatch(/Unauthorized: Invalid tunnel secret/);
    expect(failed.message).toMatch(/Trying again in \d+ s/);
    writeFileSync(join(dir, "token"), tokenFor("c2VjcmV0LXNlY3JldC1zZWNyZXQ="));
    await until((s) => s.state === "connected");
  }, 20_000);

  it("says so when the token isn't one", async () => {
    run(24563);
    writeFileSync(join(dir, "token"), "eyJub3QtYS10b2tlbg");
    const failed = await until((s) => s.state === "failed");
    expect(failed.message).toContain("Provided Tunnel token is not valid.");
  }, 20_000);
});
