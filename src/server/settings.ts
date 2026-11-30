import "server-only";
import { z } from "zod";
import type { Actor } from "./actor";
import { audit } from "./audit";
import { db } from "./db";
import { mutate } from "./mutate";

/**
 * Admin-editable settings. Every key has a zod schema and a default; values live in the
 * `settings` table. Never put secrets here (they are Docker secrets).
 */
export const settingDefinitions = {
  "files.maxUploadMb": { schema: z.number().int().min(1).max(500), default: 50 },
  "docs.reviewIntervalMonths": { schema: z.number().int().min(1).max(60), default: 12 },
  "docs.staleDueSoonDays": { schema: z.number().int().min(1).max(365), default: 30 },
  "alerts.breakglassEmails": { schema: z.array(z.email()).max(20), default: [] as string[] },
} as const;

export type SettingKey = keyof typeof settingDefinitions;
export type SettingValue<K extends SettingKey> = z.output<(typeof settingDefinitions)[K]["schema"]>;

const TTL_MS = 30_000;
const cache = new Map<string, { value: unknown; at: number }>();

export async function getSetting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as SettingValue<K>;
  const def = settingDefinitions[key];
  const row = await db.setting.findUnique({ where: { key } });
  const parsed = row ? def.schema.safeParse(row.value) : undefined;
  const value = (parsed?.success ? parsed.data : def.default) as SettingValue<K>;
  cache.set(key, { value, at: Date.now() });
  return value;
}

export async function setSetting<K extends SettingKey>(actor: Actor, key: K, value: SettingValue<K>): Promise<void> {
  const def = settingDefinitions[key];
  const parsed = def.schema.parse(value);
  await mutate(actor, async (tx) => {
    const before = await tx.setting.findUnique({ where: { key } });
    await tx.setting.upsert({
      where: { key },
      create: { key, value: parsed, updatedById: actor.userId },
      update: { value: parsed, updatedById: actor.userId },
    });
    await audit(tx, {
      action: "setting.update",
      entityType: "setting",
      entityId: key,
      before: before?.value ?? def.default,
      after: parsed,
    });
  });
  cache.delete(key);
}

export function clearSettingsCache(): void {
  cache.clear();
}
