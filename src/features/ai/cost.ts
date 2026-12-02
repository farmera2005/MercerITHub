/** What a call cost, from the per-model price table (USD per million tokens; Admin → AI). Pure. */

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export type PriceTable = Record<string, { input: number; output: number; cacheRead?: number; cacheWrite?: number }>;

/**
 * The cost in USD, to 6 decimal places. Input tokens are the uncached ones (the API reports cache
 * reads and writes separately). A model missing from the table costs 0 (and Admin → AI says so).
 */
export function costOf(prices: PriceTable, model: string, u: Usage): number {
  const p = prices[model];
  if (!p) return 0;
  const usd =
    (u.inputTokens * p.input +
      u.outputTokens * p.output +
      (u.cacheReadTokens ?? 0) * (p.cacheRead ?? 0) +
      (u.cacheWriteTokens ?? 0) * (p.cacheWrite ?? 0)) /
    1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}
