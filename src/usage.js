import { asCount, isPlainObject, roundNumber } from "./util.js";

const INPUT_KEYS = ["input", "inputTokens", "input_tokens", "prompt", "promptTokens", "prompt_tokens"];
const OUTPUT_KEYS = ["output", "outputTokens", "output_tokens", "completion", "completionTokens", "completion_tokens"];
const CACHE_READ_KEYS = [
  "cacheRead",
  "cacheReadTokens",
  "cache_read",
  "cache_read_input_tokens",
  "cachedInputTokens",
  "cached_input_tokens",
  "cached_tokens",
  "cached",
];
const CACHE_WRITE_KEYS = [
  "cacheWrite",
  "cacheWriteTokens",
  "cache_write",
  "cache_write_input_tokens",
  "cacheWriteInputTokens",
  "cache_creation_input_tokens",
  "ephemeral_1h_input_tokens",
];
const TOTAL_KEYS = ["total", "totalTokens", "total_tokens"];

function firstCount(source, keys) {
  for (const key of keys) {
    const value = asCount(source[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function firstField(source, keys) {
  for (const key of keys) {
    const value = asCount(source[key]);
    if (value !== undefined) return { value, key };
  }
  return undefined;
}

/**
 * Normalize the token fields OpenClaw exposes on hooks, transcripts, and
 * provider payloads. `input` is uncached input when the provider reports cache
 * counters separately, which is how OpenClaw persists assistant usage.
 */
export function normalizeUsage(raw) {
  if (!isPlainObject(raw)) return undefined;
  // Some surfaces nest the real counters one level down (usage.usage).
  const source = isPlainObject(raw.usage) ? { ...raw.usage, ...raw } : raw;

  const inputField = firstField(source, INPUT_KEYS);
  const output = firstCount(source, OUTPUT_KEYS);
  const detailSources = [source.prompt_tokens_details, source.input_tokens_details, source.cache, source.cache_creation].filter(
    (value) => isPlainObject(value),
  );
  let cacheRead = firstCount(source, CACHE_READ_KEYS);
  if (cacheRead === undefined) {
    for (const detail of detailSources) {
      cacheRead = firstCount(detail, CACHE_READ_KEYS);
      if (cacheRead !== undefined) break;
    }
  }
  let cacheWrite = firstCount(source, CACHE_WRITE_KEYS);
  if (cacheWrite === undefined) {
    for (const detail of detailSources) {
      cacheWrite = firstCount(detail, CACHE_WRITE_KEYS);
      if (cacheWrite !== undefined) break;
    }
  }
  let total = firstCount(source, TOTAL_KEYS);

  let input = inputField?.value;
  // OpenAI-style `prompt_tokens` includes cached tokens. Convert to OpenClaw's
  // uncached-input convention so totals never double-count the cache.
  if (
    input !== undefined &&
    (inputField.key === "prompt_tokens" || inputField.key === "promptTokens") &&
    cacheRead !== undefined &&
    cacheRead <= input
  ) {
    input -= cacheRead;
  }

  if (total === undefined) {
    const parts = [input, output, cacheRead, cacheWrite].filter((v) => v !== undefined);
    if (parts.length > 0) total = parts.reduce((sum, value) => sum + value, 0);
  }

  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined && total === undefined) {
    return undefined;
  }

  return {
    input: input ?? null,
    output: output ?? null,
    cacheRead: cacheRead ?? null,
    cacheWrite: cacheWrite ?? null,
    total: total ?? null,
  };
}

/**
 * Prompt-side counters and cache efficiency. `promptTokens` follows OpenClaw's
 * convention: uncached input + cache reads + cache writes.
 */
export function deriveUsageMetrics(usage) {
  if (!usage) {
    return { promptTokens: null, cacheHitRate: null, cacheReadShare: null };
  }
  const input = usage.input ?? 0;
  const cacheRead = usage.cacheRead ?? 0;
  const cacheWrite = usage.cacheWrite ?? 0;
  const promptTokens = input + cacheRead + cacheWrite;
  const cacheablePrompt = input + cacheRead;
  const cacheHitRate = cacheablePrompt > 0 ? roundNumber(cacheRead / cacheablePrompt, 6) : null;
  const cacheReadShare = promptTokens > 0 ? roundNumber(cacheRead / promptTokens, 6) : null;
  return {
    promptTokens: promptTokens > 0 ? promptTokens : null,
    cacheHitRate,
    cacheReadShare,
  };
}

/**
 * Read a cost object recorded by the host (assistant transcript usage.cost).
 * Only used as a fallback when local pricing cannot price the model.
 */
export function normalizeRecordedCost(raw) {
  if (!isPlainObject(raw)) return undefined;
  const input = asCount(raw.input);
  const output = asCount(raw.output);
  const cacheRead = asCount(raw.cacheRead ?? raw.cache_read);
  const cacheWrite = asCount(raw.cacheWrite ?? raw.cache_write);
  const total = asCount(raw.total);
  if (total === undefined && input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) {
    return undefined;
  }
  const summed = [input, output, cacheRead, cacheWrite].filter((v) => v !== undefined).reduce((a, b) => a + b, 0);
  return {
    input: input ?? null,
    output: output ?? null,
    cacheRead: cacheRead ?? null,
    cacheWrite: cacheWrite ?? null,
    total: total !== undefined ? total : summed,
    currency: "USD",
    source: "host-recorded",
  };
}
