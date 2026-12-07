import type { SyncCounts } from "./sync";

/** "12 new, 3 updated, 40 unchanged" (only what isn't zero). */
export function countsLine(c: SyncCounts): string {
  const parts: string[] = [];
  if (c.created) parts.push(`${c.created} new`);
  if (c.updated) parts.push(`${c.updated} updated`);
  if (c.unchanged) parts.push(`${c.unchanged} unchanged`);
  if (c.skipped) parts.push(`${c.skipped} skipped`);
  if (c.failed) parts.push(`${c.failed} failed`);
  if (c.comments) parts.push(`${c.comments} comment(s) added`);
  if (c.people) parts.push(`${c.people} person(s) added`);
  if (c.gone) parts.push(`${c.gone} gone from NinjaOne`);
  return parts.join(", ") || "nothing new";
}
