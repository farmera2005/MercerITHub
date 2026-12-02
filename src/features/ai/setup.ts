import "server-only";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { BadRequestError } from "@/server/errors";
import { afterCommit, mutate, unchanged } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { writeSetting } from "@/server/settings";
import { setStoredSecret } from "@/server/stored-secrets";
import { budgetStatus } from "./budget";
import { CHECK_PROMPT } from "./prompts/check";
import { AiCallError, AiUnavailableError, claudeText, embed, EMBEDDING_DIMENSIONS } from "./provider";
import { AiKeysInput, AiSettingsInput, AiSwitchInput, modelName } from "./schemas";
import { aiActive, aiConfigured, loadAiSettings } from "./settings";

/** Admin → AI and the setup wizard's AI step (PLAN.md §12.2): keys, check, settings, switch. */

export async function getAiSetup() {
  const s = await loadAiSettings();
  const budget = await budgetStatus(s);
  return {
    enabled: s.enabled,
    active: aiActive(s),
    configured: aiConfigured(s),
    anthropicKeySet: !!s.anthropicKey,
    anthropicKeyFromServer: s.anthropicKeySource === "server",
    voyageKeySet: !!s.voyageKey,
    voyageKeyFromServer: s.voyageKeySource === "server",
    features: s.features,
    models: s.models,
    prices: s.prices,
    budgetUsd: s.budgetUsd,
    autoApplyCategory: s.autoApplyCategory,
    autoApplyThreshold: s.autoApplyThreshold,
    budget: { spentUsd: budget.spentUsd, ratio: budget.ratio, blocked: budget.blocked },
  };
}
export type AiSetupView = Awaited<ReturnType<typeof getAiSetup>>;

export async function saveAiKeys(actor: Actor, raw: AiKeysInput) {
  const input = AiKeysInput.parse(raw);
  return mutate(actor, async (tx) => {
    if (!input.anthropicKey && !input.voyageKey) return unchanged();
    if (input.anthropicKey) await setStoredSecret(tx, actor, "anthropic_api_key", input.anthropicKey);
    if (input.voyageKey) await setStoredSecret(tx, actor, "voyage_api_key", input.voyageKey);
    return { saved: true };
  });
}

export async function saveAiSettings(actor: Actor, raw: AiSettingsInput) {
  const input = AiSettingsInput.parse(raw);
  const before = await loadAiSettings();
  return mutate(actor, async (tx) => {
    // A new embedding model: every chunk is embedded again, in the background.
    if (before.enabled && input.models.embedding !== before.models.embedding)
      afterCommit(() => enqueue("ai", "reindexAll", {}));
    let changed = false;
    changed = (await writeSetting(tx, actor, "ai.features", input.features)) || changed;
    changed = (await writeSetting(tx, actor, "ai.models", input.models)) || changed;
    changed = (await writeSetting(tx, actor, "ai.prices", input.prices)) || changed;
    changed = (await writeSetting(tx, actor, "ai.budgetUsd", input.budgetUsd)) || changed;
    changed = (await writeSetting(tx, actor, "ai.autoApplyCategory", input.autoApplyCategory)) || changed;
    changed = (await writeSetting(tx, actor, "ai.autoApplyThreshold", input.autoApplyThreshold)) || changed;
    if (!changed) return unchanged();
    return { saved: true };
  });
}

export interface AiCheck {
  label: string;
  status: "ok" | "warn" | "fail";
  detail?: string;
}

const why = (err: unknown) =>
  err instanceof AiCallError || err instanceof AiUnavailableError ? err.message : (err as Error).message;

/** Can IT Hub use the providers as set up? One small call per model; each line says what to fix. */
export async function checkAi(): Promise<AiCheck[]> {
  const s = await loadAiSettings();
  if (!aiConfigured(s))
    return [
      {
        label: "Both API keys are in",
        status: "fail",
        detail: `Missing: ${[!s.anthropicKey && "Anthropic", !s.voyageKey && "Voyage AI"].filter(Boolean).join(" and ")}.`,
      },
    ];
  const out: AiCheck[] = [];
  for (const role of ["answer", "fast"] as const) {
    const model = s.models[role];
    try {
      await claudeText({
        ctx: { feature: "CHECK" },
        role,
        prompt: CHECK_PROMPT,
        messages: [{ role: "user", content: "Connection check." }],
        maxTokens: 256,
        effort: "low",
        forCheck: true,
      });
      out.push({ label: `${modelName(model)} answered`, status: "ok" });
    } catch (err) {
      out.push({ label: `${modelName(model)} answered`, status: "fail", detail: why(err) });
    }
  }
  try {
    const { vectors } = await embed({ feature: "CHECK" }, ["Connection check."], "query", { forCheck: true });
    const ok = vectors[0]?.length === EMBEDDING_DIMENSIONS;
    out.push({
      label: `${modelName(s.models.embedding)} returned embeddings`,
      status: ok ? "ok" : "fail",
      detail: ok ? undefined : `IT Hub needs ${EMBEDDING_DIMENSIONS} dimensions.`,
    });
  } catch (err) {
    out.push({ label: `${modelName(s.models.embedding)} returned embeddings`, status: "fail", detail: why(err) });
  }
  for (const model of new Set(Object.values(s.models)))
    if (!s.prices[model])
      out.push({
        label: `A price for ${modelName(model)}`,
        status: "warn",
        detail: "Without one, its calls are logged at $0 and don't count towards the budget.",
      });
  const budget = await budgetStatus(s);
  out.push({
    label: `This month: $${budget.spentUsd.toFixed(2)} of $${s.budgetUsd} spent`,
    status: budget.blocked ? "warn" : budget.ratio >= 0.8 ? "warn" : "ok",
    detail: budget.blocked ? "The budget is spent: Claude calls are paused until next month." : undefined,
  });
  return out;
}

/** Turns AI on (only after the check passes) or off. */
export async function setAiEnabled(actor: Actor, raw: { enabled: boolean }) {
  const input = AiSwitchInput.parse(raw);
  if (input.enabled) {
    const failed = (await checkAi()).filter((c) => c.status === "fail");
    if (failed.length) throw new BadRequestError(`Fix these first: ${failed.map((f) => f.label).join("; ")}.`);
  }
  return mutate(actor, async (tx) => {
    if (!(await writeSetting(tx, actor, "ai.enabled", input.enabled))) return unchanged();
    await audit(tx, {
      action: input.enabled ? "ai.on" : "ai.off",
      entityType: "setting",
      entityId: "ai.enabled",
      summary: input.enabled ? "AI turned on" : "AI turned off",
    });
    // Index the docs (only what changed since the last time AI was on gets re-embedded).
    if (input.enabled) afterCommit(() => enqueue("ai", "reindexAll", {}));
    return { enabled: input.enabled };
  });
}

/**
 * `/api/health/deep`'s `ai`: degraded (never down: IT Hub works without AI) while the budget is
 * spent or the last few calls all failed.
 */
export async function aiHealth(): Promise<{ status: "ok" | "degraded"; detail?: string }> {
  const s = await loadAiSettings();
  if (!aiActive(s)) return { status: "ok", detail: "off" };
  const budget = await budgetStatus(s);
  if (budget.blocked) return { status: "degraded", detail: "this month's budget is spent" };
  const recent = await db.aiCallLog.findMany({
    where: { createdAt: { gte: new Date(Date.now() - 15 * 60_000) }, feature: { not: "CHECK" } },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { status: true, errorCode: true },
  });
  if (recent.length >= 3 && recent.every((r) => r.status === "ERROR"))
    return { status: "degraded", detail: `the last ${recent.length} calls failed (${recent[0]!.errorCode})` };
  return { status: "ok", detail: `$${budget.spentUsd.toFixed(2)} of $${s.budgetUsd} this month` };
}
