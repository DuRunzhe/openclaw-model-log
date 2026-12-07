import assert from "node:assert/strict";
import { test } from "node:test";

import { deriveUsageMetrics, normalizeRecordedCost, normalizeUsage } from "../src/usage.js";

test("normalizeUsage accepts OpenClaw hook fields", () => {
  assert.deepEqual(
    normalizeUsage({ input: 1437, output: 273, cacheRead: 588928, cacheWrite: 0, total: 590638 }),
    { input: 1437, output: 273, cacheRead: 588928, cacheWrite: 0, total: 590638 },
  );
});

test("normalizeUsage accepts provider aliases and derives a total", () => {
  assert.deepEqual(
    normalizeUsage({
      prompt_tokens: 100,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 40 },
    }),
    { input: 60, output: 20, cacheRead: 40, cacheWrite: null, total: 120 },
  );
});

test("normalizeUsage prefers explicit total and tolerates missing fields", () => {
  assert.deepEqual(normalizeUsage({ input: 10, total_tokens: 99 }), {
    input: 10,
    output: null,
    cacheRead: null,
    cacheWrite: null,
    total: 99,
  });
  assert.equal(normalizeUsage({}), undefined);
  assert.equal(normalizeUsage(null), undefined);
});

test("deriveUsageMetrics computes prompt tokens and cache hit rate", () => {
  const metrics = deriveUsageMetrics({ input: 1437, output: 273, cacheRead: 588928, cacheWrite: 0, total: 590638 });
  assert.equal(metrics.promptTokens, 590365);
  assert.equal(metrics.cacheHitRate, 0.997566);
  assert.equal(metrics.cacheReadShare, 0.997566);

  assert.deepEqual(deriveUsageMetrics(null), { promptTokens: null, cacheHitRate: null, cacheReadShare: null });
  assert.equal(deriveUsageMetrics({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }).cacheHitRate, null);
});

test("normalizeRecordedCost keeps provider cost components", () => {
  const cost = normalizeRecordedCost({ input: 0.0004, output: 0.0003, cacheRead: 0.0035, cacheWrite: 0, total: 0.0042 });
  assert.equal(cost.total, 0.0042);
  assert.equal(cost.source, "host-recorded");
  assert.equal(normalizeRecordedCost({}), undefined);
  assert.equal(normalizeRecordedCost({ total: 0 }).total, 0);
});
