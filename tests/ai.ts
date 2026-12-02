import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll } from "vitest";
import { principalKeysFor, systemActor, type Actor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, writeSetting } from "@/server/settings";
import { setStoredSecret } from "@/server/stored-secrets";

/**
 * The AI stand-in (docker/dev/ai) for database tests: started once per file on its own port,
 * with IT Hub pointed at it. Returns helpers to read what was sent and to reset it.
 */
export function withAiStandin(port: number) {
  const url = `http://localhost:${port}`;
  let proc: ChildProcess | undefined;
  beforeAll(async () => {
    process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
    process.env.AI_ANTHROPIC_URL = url;
    process.env.AI_VOYAGE_URL = url;
    resetConfigForTests();
    proc = spawn(process.execPath, ["docker/dev/ai/server.mjs"], {
      env: { ...process.env, AI_STANDIN_PORT: String(port) },
      stdio: "ignore",
    });
    for (let i = 0; i < 100; i++) {
      const up = await fetch(`${url}/healthz`).then(
        (r) => r.ok,
        () => false,
      );
      if (up) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 30_000);
  afterAll(() => {
    proc?.kill();
  });
  return {
    url,
    /** Everything sent to the stand-in since the last reset, as one JSON string. */
    sent: async () => JSON.stringify(await (await fetch(`${url}/_test/requests`)).json()),
    reset: () => fetch(`${url}/_test/reset`, { method: "POST" }),
  };
}

/** Keys in and AI on (call after resetDb() and bootstrap()). */
export async function turnAiOn(
  extra: (tx: Parameters<Parameters<typeof mutate>[1]>[0]) => Promise<unknown> = async () => {},
) {
  const sys = systemActor();
  await mutate(sys, async (tx) => {
    await setStoredSecret(tx, sys, "anthropic_api_key", "test-key");
    await setStoredSecret(tx, sys, "voyage_api_key", "test-key");
    await writeSetting(tx, sys, "ai.enabled", true);
    await extra(tx);
  });
  clearSettingsCache();
}

/** An actor for a user row, with the requester role plus these. */
export const personActor = (id: string, roles: Actor["roles"]): Actor => ({
  kind: "user",
  userId: id,
  displayName: "x",
  roles: ["REQUESTER", ...roles],
  groupIds: [],
  principalKeys: principalKeysFor(["REQUESTER", ...roles], []),
});
