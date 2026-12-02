import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { principalKeysFor, type Actor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { clearSettingsCache } from "@/server/settings";
import { aiHealth, checkAi, getAiSetup, saveAiKeys, saveAiSettings, setAiEnabled } from "./setup";

/** Admin → AI (PLAN.md §12.2) against the AI stand-in. */
const PORT = 4720;
let proc: ChildProcess;
let admin: Actor;

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  process.env.AI_ANTHROPIC_URL = `http://localhost:${PORT}`;
  process.env.AI_VOYAGE_URL = `http://localhost:${PORT}`;
  resetConfigForTests();
  proc = spawn(process.execPath, ["docker/dev/ai/server.mjs"], {
    env: { ...process.env, AI_STANDIN_PORT: String(PORT) },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`http://localhost:${PORT}/healthz`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 100));
  }
}, 30_000);
afterAll(() => proc?.kill());

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  clearSettingsCache();
  const u = await db.user.create({ data: { email: "boss@ithub.test", name: "Boss", roles: ["ADMIN"] } });
  admin = {
    kind: "user",
    userId: u.id,
    displayName: "Boss",
    roles: ["REQUESTER", "ADMIN"],
    groupIds: [],
    principalKeys: principalKeysFor(["REQUESTER", "ADMIN"], []),
  };
});

const settings = {
  features: {
    ask: true,
    triage: true,
    duplicates: false,
    summaries: true,
    ticketPanel: true,
    kbDrafts: true,
    digest: true,
  },
  models: { answer: "claude-sonnet-5-5", fast: "claude-haiku-5-5", embedding: "voyage-3.5" },
  prices: {
    "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    "voyage-3.5": { input: 0.06, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  budgetUsd: 500,
  autoApplyCategory: false,
  autoApplyThreshold: 0.9,
};

describe("Admin → AI", () => {
  it("stores the keys encrypted, never shows them, checks them, and turns on", async () => {
    expect(await getAiSetup()).toMatchObject({ configured: false, active: false, budgetUsd: 500 });
    expect(await checkAi()).toEqual([expect.objectContaining({ status: "fail", label: "Both API keys are in" })]);

    await saveAiKeys(admin, { anthropicKey: "sk-test-anthropic", voyageKey: "voyage-test" });
    clearSettingsCache();
    const view = await getAiSetup();
    expect(view).toMatchObject({ configured: true, anthropicKeySet: true, voyageKeySet: true });
    expect(JSON.stringify(view)).not.toContain("sk-test-anthropic");
    expect(JSON.stringify(await db.storedSecret.findMany())).not.toContain("sk-test-anthropic");
    expect(await db.auditEvent.count({ where: { action: "secret.set" } })).toBe(2);

    const checks = await checkAi();
    expect(checks.map((c) => [c.label, c.status])).toEqual([
      ["Claude Sonnet 5.5 answered", "ok"],
      ["Claude Haiku 5.5 answered", "ok"],
      ["Voyage 3.5 returned embeddings", "ok"],
      ["This month: $0.00 of $500 spent", "ok"],
    ]);
    // The check's calls are logged as CHECK, outside real usage.
    expect(await db.aiCallLog.groupBy({ by: ["feature"], _count: true })).toEqual([
      expect.objectContaining({ feature: "CHECK", _count: 3 }),
    ]);

    await setAiEnabled(admin, { enabled: true });
    clearSettingsCache();
    expect((await getAiSetup()).active).toBe(true);
    expect(await db.auditEvent.count({ where: { action: "ai.on" } })).toBe(1);
  });

  it("won't turn on while a check fails, and says which", async () => {
    await saveAiKeys(admin, { anthropicKey: "bad-key", voyageKey: "voyage-test" });
    clearSettingsCache();
    const failed = (await checkAi()).filter((c) => c.status === "fail");
    expect(failed.map((c) => c.detail)).toEqual([
      "The Anthropic API key was refused.",
      "The Anthropic API key was refused.",
    ]);
    await expect(setAiEnabled(admin, { enabled: true })).rejects.toThrow(/Claude Sonnet 5.5 answered/);
  });

  it("saves features, models, prices and the budget; warns about a model without a price", async () => {
    await saveAiKeys(admin, { anthropicKey: "sk-test", voyageKey: "voyage-test" });
    await saveAiSettings(admin, {
      ...settings,
      models: { ...settings.models, answer: "claude-opus-5-5" },
      budgetUsd: 750,
    });
    clearSettingsCache();
    expect(await getAiSetup()).toMatchObject({
      features: { duplicates: false },
      models: { answer: "claude-opus-5-5" },
      budgetUsd: 750,
    });
    expect((await checkAi()).find((c) => c.status === "warn")?.label).toBe("A price for Claude Opus 5.5");
    await expect(saveAiSettings(admin, { ...settings, budgetUsd: 0 })).rejects.toThrow(/at least \$1/);
  });

  it("health: off, ok, then degraded when the budget is spent or the last calls failed", async () => {
    expect(await aiHealth()).toEqual({ status: "ok", detail: "off" });
    await saveAiKeys(admin, { anthropicKey: "sk-test", voyageKey: "voyage-test" });
    await setAiEnabled(admin, { enabled: true });
    clearSettingsCache();
    expect(await aiHealth()).toMatchObject({ status: "ok" });

    const log = { provider: "ANTHROPIC" as const, model: "claude-haiku-5-5", latencyMs: 5 };
    for (let i = 0; i < 3; i++)
      await db.aiCallLog.create({ data: { ...log, feature: "TRIAGE", status: "ERROR", errorCode: "529" } });
    expect(await aiHealth()).toEqual({ status: "degraded", detail: "the last 3 calls failed (529)" });

    await db.aiCallLog.create({ data: { ...log, feature: "ASK", status: "OK", costUsd: 600 } });
    expect(await aiHealth()).toEqual({ status: "degraded", detail: "this month's budget is spent" });
  });
});
