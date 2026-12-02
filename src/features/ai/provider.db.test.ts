import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { systemActor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, writeSetting } from "@/server/settings";
import { setStoredSecret } from "@/server/stored-secrets";
import { monthStart } from "./budget";
import {
  AiCallError,
  AiUnavailableError,
  claudeStream,
  claudeStructured,
  claudeText,
  embed,
  type StreamEvent,
} from "./provider";

/** The provider wrapper against the AI stand-in (docker/dev/ai): what's sent, logged and refused. */
const PORT = 4710;
const URL_ = `http://localhost:${PORT}`;
let proc: ChildProcess;

const standin = {
  requests: async () =>
    (await (await fetch(`${URL_}/_test/requests`)).json()) as Array<{
      path: string;
      beta: string | null;
      body: Record<string, unknown>;
    }>,
  reset: () => fetch(`${URL_}/_test/reset`, { method: "POST" }),
  fail: (path: string, status: number, times: number) =>
    fetch(`${URL_}/_test/fail`, { method: "POST", body: JSON.stringify({ path, status, times }) }),
};

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  process.env.AI_ANTHROPIC_URL = URL_;
  process.env.AI_VOYAGE_URL = URL_;
  resetConfigForTests();
  proc = spawn(process.execPath, ["docker/dev/ai/server.mjs"], {
    env: { ...process.env, AI_STANDIN_PORT: String(PORT) },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`${URL_}/healthz`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 100));
  }
}, 30_000);
afterAll(() => proc?.kill());

async function setUp({ enabled = true, anthropicKey = "test-key" } = {}) {
  const actor = systemActor();
  await mutate(actor, async (tx) => {
    await setStoredSecret(tx, actor, "anthropic_api_key", anthropicKey);
    await setStoredSecret(tx, actor, "voyage_api_key", "test-key");
    await writeSetting(tx, actor, "ai.enabled", enabled);
  });
  clearSettingsCache();
}

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  clearSettingsCache();
  await standin.reset();
});

const prompt = { id: "test", version: "test-1", system: "You are a test." };

describe("Claude calls", () => {
  it("masks secrets before sending, and logs tokens, cost and sources, never the text", async () => {
    await setUp();
    const r = await claudeText({
      ctx: { feature: "SUMMARY", sourceRefs: { pages: ["p1"] } },
      role: "fast",
      prompt,
      messages: [{ role: "user", content: "The scale PC password: Harvest#2026 stopped working." }],
    });
    expect(r.text).toContain("Stand-in reply");
    const [sent] = await standin.requests();
    expect(JSON.stringify(sent!.body)).not.toContain("Harvest#2026");
    expect(JSON.stringify(sent!.body)).toContain("[masked password]");
    expect(sent!.body).toMatchObject({ model: "claude-haiku-5-5", output_config: { effort: "low" } });
    expect(sent!.beta).toBeNull(); // no fallback on Haiku

    const [log] = await db.aiCallLog.findMany();
    expect(log).toMatchObject({
      feature: "SUMMARY",
      provider: "ANTHROPIC",
      model: "claude-haiku-5-5",
      promptVersion: "test-1",
      maskedCount: 1,
      status: "OK",
      sourceRefs: { pages: ["p1"] },
    });
    expect(log!.inputTokens).toBeGreaterThan(0);
    expect(Number(log!.costUsd)).toBeGreaterThan(0);
    expect(JSON.stringify(log)).not.toContain("Harvest");
  });

  it("asks for the server-side refusal fallback on Sonnet only", async () => {
    await setUp();
    await claudeText({ ctx: { feature: "ASK" }, role: "answer", prompt, messages: [{ role: "user", content: "hi" }] });
    const [sent] = await standin.requests();
    expect(sent!.beta).toContain("server-side-fallback-2026-07-01");
    expect(sent!.body).toMatchObject({ model: "claude-sonnet-5-5", fallbacks: "default" });
  });

  it("returns structured output that matches the schema", async () => {
    await setUp();
    const schema = z.object({
      category: z.enum(["Printers", "Network", "Email"]),
      confidence: z.number().min(0).max(1),
    });
    const r = await claudeStructured({
      ctx: { feature: "TRIAGE" },
      role: "fast",
      prompt,
      schema,
      messages: [{ role: "user", content: "The label printer in the scale house jams. Printers" }],
    });
    expect(r.output).toEqual({ category: "Printers", confidence: 0.8 });
  });

  it("streams text and citations from search results", async () => {
    await setUp();
    const events: StreamEvent[] = [];
    const r = await claudeStream({
      ctx: { feature: "ASK" },
      role: "answer",
      prompt,
      onEvent: (e) => events.push(e),
      messages: [
        {
          role: "user",
          content: [
            {
              type: "search_result",
              source: "page:1#a1",
              title: "Restart the scale indicator",
              content: [{ type: "text", text: "Hold the zero key for five seconds to restart the scale indicator." }],
              citations: { enabled: true },
            },
            { type: "text", text: "How do I restart the scale indicator?" },
          ],
        },
      ],
    });
    expect(events.some((e) => e.type === "citation" && e.citation.type === "search_result_location")).toBe(true);
    expect(
      events
        .filter((e) => e.type === "text")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toBe(r.text);
    expect(r.text).toContain("Hold the zero key");
  });
});

describe("embeddings", () => {
  it("returns 1024 numbers per text, related text closer than unrelated, and logs the cost", async () => {
    await setUp();
    const { vectors, model } = await embed(
      { feature: "EMBEDDING" },
      [
        "Restart the scale indicator in the scale house",
        "The scale house indicator needs a restart",
        "Order new toner for the office printer",
      ],
      "document",
    );
    expect(model).toBe("voyage-3.5");
    expect(vectors.map((v) => v.length)).toEqual([1024, 1024, 1024]);
    const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);
    expect(cos(vectors[0]!, vectors[1]!)).toBeGreaterThan(cos(vectors[0]!, vectors[2]!));
    const [log] = await db.aiCallLog.findMany();
    expect(log).toMatchObject({ provider: "VOYAGE", feature: "EMBEDDING", status: "OK" });
  });
});

describe("refusing and failing", () => {
  it("sends nothing while AI is off", async () => {
    await setUp({ enabled: false });
    await expect(
      claudeText({ ctx: { feature: "ASK" }, role: "fast", prompt, messages: [{ role: "user", content: "x" }] }),
    ).rejects.toMatchObject({ reason: "off" });
    await expect(embed({ feature: "EMBEDDING" }, ["x"], "query")).rejects.toBeInstanceOf(AiUnavailableError);
    expect(await standin.requests()).toEqual([]);
  });

  it("stops Claude calls once the month's budget is spent; embeddings carry on", async () => {
    await setUp();
    await db.aiCallLog.create({
      data: {
        feature: "ASK",
        provider: "ANTHROPIC",
        model: "claude-sonnet-5-5",
        costUsd: 500,
        latencyMs: 1,
        status: "OK",
      },
    });
    await expect(
      claudeText({ ctx: { feature: "ASK" }, role: "answer", prompt, messages: [{ role: "user", content: "x" }] }),
    ).rejects.toMatchObject({ reason: "budget" });
    expect(await db.aiCallLog.count({ where: { status: "BUDGET_BLOCKED" } })).toBe(1);
    await embed({ feature: "EMBEDDING" }, ["x"], "query");
    expect((await standin.requests()).map((r) => r.path)).toEqual(["/v1/embeddings"]);
  });

  it("logs provider errors, refusals and a refused key, and says what went wrong", async () => {
    await setUp();
    await standin.fail("/v1/messages", 500, 3); // the SDK retries twice
    await expect(
      claudeText({ ctx: { feature: "ASK" }, role: "fast", prompt, messages: [{ role: "user", content: "x" }] }),
    ).rejects.toMatchObject({ code: "500" });
    await expect(
      claudeText({
        ctx: { feature: "ASK" },
        role: "fast",
        prompt,
        messages: [{ role: "user", content: "x [[refuse]]" }],
      }),
    ).rejects.toMatchObject({ code: "refusal" });
    expect(
      (await db.aiCallLog.findMany({ orderBy: { createdAt: "asc" } })).map((l) => [l.status, l.errorCode]),
    ).toEqual([
      ["ERROR", "500"],
      ["REFUSAL", null],
    ]);

    await setUp({ anthropicKey: "bad-key" });
    const err = await claudeText({
      ctx: { feature: "ASK" },
      role: "fast",
      prompt,
      messages: [{ role: "user", content: "x" }],
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiCallError);
    expect((err as Error).message).toMatch(/key was refused/);
  });
});

describe("the budget month", () => {
  it("starts at midnight on the 1st in the business time zone, across daylight saving", () => {
    // 10 pm on 30 November in New York is still November there.
    expect(monthStart(new Date("2026-12-01T03:00:00Z"), "America/New_York").toISOString()).toBe(
      "2026-11-01T04:00:00.000Z", // EDT, before the clocks went back
    );
    expect(monthStart(new Date("2026-12-02T12:00:00Z"), "America/New_York").toISOString()).toBe(
      "2026-12-01T05:00:00.000Z", // EST
    );
  });
});
