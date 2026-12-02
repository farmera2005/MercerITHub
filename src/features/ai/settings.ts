import "server-only";
import { getSetting, type SettingValue } from "@/server/settings";
import { resolveSecret, type SecretSource } from "@/server/stored-secrets";

/** The AI layer's settings and keys (PLAN.md §12), read together. */
export interface AiSettings {
  enabled: boolean;
  features: SettingValue<"ai.features">;
  models: SettingValue<"ai.models">;
  prices: SettingValue<"ai.prices">;
  budgetUsd: number;
  autoApplyCategory: boolean;
  autoApplyThreshold: number;
  anthropicKey?: string;
  voyageKey?: string;
  anthropicKeySource: SecretSource;
  voyageKeySource: SecretSource;
}

export type AiFeatureSwitch = keyof SettingValue<"ai.features">;

export async function loadAiSettings(): Promise<AiSettings> {
  const [enabled, features, models, prices, budgetUsd, autoApplyCategory, autoApplyThreshold, anthropic, voyage] =
    await Promise.all([
      getSetting("ai.enabled"),
      getSetting("ai.features"),
      getSetting("ai.models"),
      getSetting("ai.prices"),
      getSetting("ai.budgetUsd"),
      getSetting("ai.autoApplyCategory"),
      getSetting("ai.autoApplyThreshold"),
      resolveSecret("anthropic_api_key"),
      resolveSecret("voyage_api_key"),
    ]);
  return {
    enabled,
    features,
    models,
    prices,
    budgetUsd,
    autoApplyCategory,
    autoApplyThreshold,
    anthropicKey: anthropic.value,
    voyageKey: voyage.value,
    anthropicKeySource: anthropic.source,
    voyageKeySource: voyage.source,
  };
}

/** Both keys are in: the check can run. */
export const aiConfigured = (s: AiSettings) => !!s.anthropicKey && !!s.voyageKey;
/** AI is on (after a passing check) and can be used. */
export const aiActive = (s: AiSettings) => s.enabled && aiConfigured(s);
/** One feature is on, under the master switch. */
export const featureOn = (s: AiSettings, f: AiFeatureSwitch) => aiActive(s) && s.features[f];
