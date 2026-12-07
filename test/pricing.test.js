import assert from "node:assert/strict";
import { test } from "node:test";

import { buildPricingIndex, computeUsageCost, normalizeRates } from "../src/pricing.js";

test("normalizeRates keeps only finite non-negative rate fields", () => {
  assert.deepEqual(normalizeRates({ input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 }), {
    input: 0.3,
    output: 1.2,
    cacheRead: 0.006,
    cacheWrite: 0,
  });
  assert.deepEqual(normalizeRates({ input: -1, output: Number.NaN }), undefined);
  assert.deepEqual(normalizeRates({ input: 1, tieredPricing: [{}] }), { input: 1, tiered: true });
});

test("buildPricingIndex reads config providers, bare ids, and plugin overrides", () => {
  const config = {
    models: {
      providers: {
        deepseek: {
          models: [{ id: "deepseek-flash", cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 } }],
        },
      },
    },
  };
  const index = buildPricingIndex({
    config,
    overrides: {
      "deepseek/deepseek-flash": { output: 2 },
      "hongmacc/opus-4": { input: 15, output: 75 },
    },
  });

  const deepseek = index.lookup("deepseek", "deepseek-flash");
  assert.equal(deepseek.source, "plugin-config");
  assert.equal(deepseek.rates.input, 0.3);
  assert.equal(deepseek.rates.output, 2);

  assert.equal(index.lookup("DEEPSEEK", "DeepSeek-Flash").rates.input, 0.3);
  assert.equal(index.lookup("deepseek", "deepseek/deepseek-flash").rates.input, 0.3);

  const opus = index.lookup("hongmacc", "opus-4");
  assert.equal(opus.rates.output, 75);
  assert.equal(opus.source, "plugin-config");

  assert.equal(index.lookup("unknown", "unknown-model"), undefined);
});

test("computeUsageCost matches a real DeepSeek usage record", () => {
  const usage = { input: 1437, output: 273, cacheRead: 588928, cacheWrite: 0, total: 590638 };
  const cost = computeUsageCost(usage, { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 });

  assert.equal(cost.status, "complete");
  assert.equal(cost.input, 0.0004311);
  assert.equal(cost.output, 0.0003276);
  assert.equal(cost.cacheRead, 0.003533568);
  assert.equal(cost.total, 0.004292268);
});

test("computeUsageCost marks missing rate categories as partial", () => {
  const cost = computeUsageCost({ input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 }, { input: 1 });
  assert.equal(cost.status, "partial");
  assert.equal(cost.input, 1);
  assert.equal(cost.output, null);
  assert.equal(cost.total, 1);
});

test("computeUsageCost refuses to price a total with no token split", () => {
  const cost = computeUsageCost(
    { input: null, output: null, cacheRead: null, cacheWrite: null, total: 1000 },
    { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
  );
  assert.equal(cost.status, "unavailable");
  assert.equal(cost.total, null);
});
