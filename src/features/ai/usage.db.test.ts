import { beforeEach, describe, expect, it, vi } from "vitest";
import { personActor, turnAiOn, withAiStandin } from "../../../tests/ai";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { bootstrap } from "../../../scripts/bootstrap";
import type { Actor } from "@/server/actor";
import { db } from "@/server/db";
import { ForbiddenError } from "@/server/errors";
import { monthStart } from "./budget";
import { maybeAlertBudget } from "./budget-alert";
import { AiUnavailableError, claudeText } from "./provider";
import { aiUsage } from "./usage";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

/** Usage and the budget cap (PLAN.md §12.1 I, §12.2) against the AI stand-in. */
withAiStandin(4764);
let admin: Actor;
let agent: Actor;

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  await turnAiOn();
  admin = personActor((await db.user.create({ data: { email: "ada@ithub.test", name: "Ada", roles: ["ADMIN"] } })).id, [
    "ADMIN",
  ]);
  agent = personActor(
    (await db.user.create({ data: { email: "alex@ithub.test", name: "Alex", roles: ["AGENT"] } })).id,
    ["AGENT"],
  );
});

/** Spend already logged this month (the default cap is $500). */
const spent = (usd: number, at = new Date()) =>
  db.aiCallLog.create({
    data: {
      feature: "ASK",
      provider: "ANTHROPIC",
      model: "claude-sonnet-5-5",
      costUsd: usd,
      latencyMs: 1200,
      status: "OK",
      createdAt: at,
    },
  });

const ping = () =>
  claudeText({
    ctx: { feature: "ASK", userId: admin.userId },
    role: "answer",
    prompt: { id: "t", version: "t-1", system: "Answer briefly." },
    messages: [{ role: "user", content: "Hello" }],
  });

const alerts = () => db.notification.findMany({ where: { event: "ai.budget" }, orderBy: { createdAt: "asc" } });

describe("the budget cap", () => {
  it("alerts Admins once at 80%, once at 100%, then stops Claude calls", async () => {
    await spent(100);
    expect(await maybeAlertBudget({ budgetUsd: 500 })).toBeNull();

    // A call that takes spend past 80% sends the alert, to Admins only.
    await spent(300);
    await ping();
    const first = await alerts();
    expect(first.map((a) => a.userId)).toEqual([admin.userId]);
    expect(first[0]!.title).toContain("80%");
    await ping();
    expect(await alerts()).toHaveLength(1); // once a month

    // At the cap: calls stop (logged as over budget) and the 100% alert goes out once.
    await spent(100);
    await expect(ping()).rejects.toMatchObject({ reason: "budget" });
    await expect(ping()).rejects.toBeInstanceOf(AiUnavailableError);
    const all = await alerts();
    expect(all).toHaveLength(2);
    expect(all[1]!.title).toContain("paused");
    expect(await db.aiCallLog.count({ where: { status: "BUDGET_BLOCKED" } })).toBe(2);
    expect(await db.auditEvent.count({ where: { action: "ai.budget_alert" } })).toBe(2);
  });

  it("starts again on the 1st", async () => {
    const lastMonth = new Date(monthStart(new Date()).getTime() - 86_400_000);
    await spent(600, lastMonth);
    expect(await maybeAlertBudget({ budgetUsd: 500 })).toBeNull();
    await expect(ping()).resolves.toMatchObject({ text: expect.any(String) });
  });
});

describe("the usage page", () => {
  it("is for Admins", async () => {
    await expect(aiUsage(agent)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("adds up spend by day, feature and model, with latency and errors", async () => {
    await spent(1.5);
    await spent(0.5);
    await db.aiCallLog.create({
      data: {
        feature: "TRIAGE",
        provider: "ANTHROPIC",
        model: "claude-haiku-5-5",
        costUsd: 0,
        latencyMs: 300,
        status: "ERROR",
        errorCode: "529",
      },
    });
    const u = await aiUsage(admin);
    expect(u.budget.spentUsd).toBeCloseTo(2);
    const today = u.days.filter((d) => !d.future).at(-1)!;
    expect(today.costUsd).toBeCloseTo(2);
    expect(today.calls).toBe(3);
    const ask = u.features.find((f) => f.feature === "ASK")!;
    expect(ask).toMatchObject({ calls: 2, errors: 0, p95Ms: 1200 });
    expect(u.features.find((f) => f.feature === "TRIAGE")).toMatchObject({ errors: 1, p95Ms: null });
    expect(u.models.map((m) => m.model)).toEqual(["claude-sonnet-5-5", "claude-haiku-5-5"]);
    expect(u.errors).toHaveLength(1);
    expect(u.totals.calls).toBe(3);
  });

  it("times triage from the ticket being raised to its suggestions", async () => {
    const requester = personActor((await db.user.create({ data: { email: "r@ithub.test", name: "R" } })).id, []);
    const { createTicket } = await import("@/features/tickets/service/tickets");
    for (const secs of [2, 4, 20]) {
      const t = await createTicket(requester, {
        type: "INCIDENT",
        title: `Printer jams ${secs}`,
        descriptionHtml: "<p>Jams.</p>",
        urgency: "LOW",
      });
      const created = (await db.ticket.findUniqueOrThrow({ where: { id: t.id } })).createdAt;
      await db.aiSuggestion.create({
        data: {
          ticketId: t.id,
          feature: "TRIAGE",
          model: "claude-haiku-5-5",
          output: { fields: {} },
          createdAt: new Date(created.getTime() + secs * 1000),
        },
      });
    }
    const u = await aiUsage(admin);
    expect(u.triage).toMatchObject({ tickets: 3, p50Ms: 4000 });
    expect(u.triage.p95Ms).toBeGreaterThan(15_000);
  });
});
