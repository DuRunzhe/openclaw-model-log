import fs from "node:fs";
import path from "node:path";

import { asCount, isPlainObject, roundNumber } from "./util.js";

const RATE_KEYS = ["input", "output", "cacheRead", "cacheWrite"];
const MODELS_JSON_CACHE = new Map();
const MODELS_JSON_CACHE_LIMIT = 16;

/**
 * Normalize one cost table entry. Accepts OpenClaw's `models.providers.*.models[].cost`
 * shape: USD per 1M tokens for input, output, cacheRead, and cacheWrite.
 */
export function normalizeRates(raw) {
  if (!isPlainObject(raw)) return undefined;
  const rates = {};
  let found = false;
  for (const key of RATE_KEYS) {
    const value = asCount(raw[key]);
    if (value !== undefined) {
      rates[key] = value;
      found = true;
    }
  }
  if (!found) return undefined;
  if (Array.isArray(raw.tieredPricing) && raw.tieredPricing.length > 0) {
    rates.tiered = true;
  }
  return rates;
}

function mergeRates(base, extra) {
  if (!base) return extra ? { ...extra } : undefined;
  if (!extra) return base;
  const merged = { ...base, ...extra };
  if (base.tiered || extra.tiered) merged.tiered = true;
  return merged;
}

function providerEntries(providers) {
  if (!isPlainObject(providers)) return [];
  const out = [];
  for (const [providerId, provider] of Object.entries(providers)) {
    if (!isPlainObject(provider) || !Array.isArray(provider.models)) continue;
    for (const model of provider.models) {
      if (!isPlainObject(model)) continue;
      const id = typeof model.id === "string" ? model.id.trim() : "";
      const rates = normalizeRates(model.cost);
      if (!id || !rates) continue;
      out.push({ provider: providerId, model: id, rates });
    }
  }
  return out;
}

function readModelsJson(agentDir) {
  if (!agentDir) return undefined;
  const file = path.join(agentDir, "models.json");
  try {
    const stat = fs.statSync(file);
    const cached = MODELS_JSON_CACHE.get(file);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.data;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (MODELS_JSON_CACHE.size >= MODELS_JSON_CACHE_LIMIT) {
      const oldest = MODELS_JSON_CACHE.keys().next().value;
      if (oldest !== undefined) MODELS_JSON_CACHE.delete(oldest);
    }
    MODELS_JSON_CACHE.set(file, { mtimeMs: stat.mtimeMs, data: parsed });
    return parsed;
  } catch {
    return undefined;
  }
}

function keyFor(provider, model) {
  return `${String(provider).trim().toLowerCase()}/${String(model).trim().toLowerCase()}`;
}

function bareKeyFor(model) {
  return String(model).trim().toLowerCase();
}

/**
 * Build a price lookup table.
 *
 * Source priority (low to high), matching how OpenClaw resolves costs:
 *   1. the agent's `models.json` catalog snapshot
 *   2. explicit `models.providers.*.models[].cost` entries in openclaw config
 *   3. this plugin's `pricing` overrides
 */
export function buildPricingIndex({ config, agentDir, overrides }) {
  /** @type {Map<string, { rates: Record<string, number>, source: string, bare?: boolean }>} */
  const entries = new Map();

  const add = (provider, model, rates, source, bare) => {
    const key = bare ? bareKeyFor(model) : keyFor(provider, model);
    if (!key || key === "/") return;
    const existing = entries.get(key);
    entries.set(key, {
      rates: mergeRates(existing?.rates, rates),
      source,
      bare: Boolean(bare),
    });
  };

  for (const item of providerEntries(readModelsJson(agentDir)?.providers)) {
    add(item.provider, item.model, item.rates, "agent-models-json", false);
    add(item.provider, item.model, item.rates, "agent-models-json", true);
  }

  for (const item of providerEntries(config?.models?.providers)) {
    add(item.provider, item.model, item.rates, "config", false);
    add(item.provider, item.model, item.rates, "config", true);
  }

  if (isPlainObject(overrides)) {
    for (const [rawKey, rawRates] of Object.entries(overrides)) {
      const key = String(rawKey).trim().toLowerCase();
      const rates = normalizeRates(rawRates);
      if (!key || !rates) continue;
      const slash = key.indexOf("/");
      if (slash > 0) {
        add(key.slice(0, slash), key.slice(slash + 1), rates, "plugin-config", false);
      } else {
        add("", key, rates, "plugin-config", true);
      }
    }
  }

  return {
    size: entries.size,
    /**
     * @param {string} provider
     * @param {string} model
     * @returns {{ rates: Record<string, number>, source: string } | undefined}
     */
    lookup(provider, model) {
      const providerId = String(provider ?? "").trim().toLowerCase();
      const modelId = String(model ?? "").trim();
      if (!modelId) return undefined;

      const candidates = [];
      const seen = new Set();
      const push = (key, bare) => {
        if (!key || seen.has(key)) return;
        seen.add(key);
        candidates.push({ key, bare });
      };

      push(keyFor(providerId, modelId), false);
      push(bareKeyFor(modelId), true);
      if (modelId.includes("/")) {
        const tail = modelId.slice(modelId.indexOf("/") + 1);
        push(keyFor(providerId, tail), false);
        push(bareKeyFor(tail), true);
        if (providerId && modelId.toLowerCase().startsWith(`${providerId}/`)) {
          push(keyFor(providerId, tail), false);
        }
      }

      for (const candidate of candidates) {
        const entry = entries.get(candidate.key);
        if (entry && (!candidate.bare || entry.bare)) {
          return { rates: entry.rates, source: entry.source };
        }
      }
      return undefined;
    },
  };
}

/**
 * Price a normalized usage object against a normalized rate table.
 * Values are USD. Missing rates for token categories that were actually used
 * downgrade the result to `partial` instead of silently dropping money.
 */
export function computeUsageCost(usage, rates) {
  if (!usage || !rates) {
    return { currency: "USD", input: null, output: null, cacheRead: null, cacheWrite: null, total: null, status: "unavailable", source: "none" };
  }

  const hasTokenCounts = RATE_KEYS.some((key) => typeof usage[key] === "number");
  if (!hasTokenCounts) {
    return { currency: "USD", input: null, output: null, cacheRead: null, cacheWrite: null, total: null, status: "unavailable", source: "none" };
  }

  const cost = { currency: "USD", status: "complete" };
  let total = 0;
  let priced = 0;
  let partial = false;

  for (const key of RATE_KEYS) {
    const tokens = usage[key];
    if (typeof tokens !== "number") {
      cost[key] = null;
      partial = true;
      continue;
    }
    const rate = rates[key];
    if (rate === undefined) {
      cost[key] = null;
      if (tokens > 0) partial = true;
      continue;
    }
    const value = (tokens * rate) / 1_000_000;
    cost[key] = roundNumber(value);
    total += value;
    priced += 1;
  }

  if (priced === 0) {
    cost.total = null;
    cost.status = "unavailable";
    return cost;
  }

  cost.total = roundNumber(total);
  cost.status = partial ? "partial" : "complete";
  if (rates.tiered) cost.tiered = true;
  return cost;
}
