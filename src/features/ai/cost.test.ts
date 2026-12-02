import { describe, expect, it } from "vitest";
import { costOf } from "./cost";

const prices = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "voyage-3.5": { input: 0.06, output: 0 },
};

describe("costOf", () => {
  it("prices input, output and cache tokens per million", () => {
    // 10k input ($0.02) + 1k output ($0.01) + 20k cache reads ($0.002) + 4k cache writes ($0.01)
    expect(
      costOf(prices, "claude-sonnet-5-5", {
        inputTokens: 10_000,
        outputTokens: 1_000,
        cacheReadTokens: 20_000,
        cacheWriteTokens: 4_000,
      }),
    ).toBe(0.042);
  });

  it("prices embeddings by input tokens alone", () => {
    expect(costOf(prices, "voyage-3.5", { inputTokens: 1_000_000, outputTokens: 0 })).toBe(0.06);
  });

  it("costs 0 for a model without a price, and rounds to 6 places", () => {
    expect(costOf(prices, "claude-unknown", { inputTokens: 5000, outputTokens: 5000 })).toBe(0);
    expect(costOf(prices, "claude-sonnet-5-5", { inputTokens: 1, outputTokens: 0 })).toBe(0.000002);
  });
});
