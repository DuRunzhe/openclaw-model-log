import { randomUUID } from "node:crypto";
import path from "node:path";

import { buildContextBreakdown, summarizeLlmInput } from "./context.js";
import { buildPricingIndex, computeUsageCost } from "./pricing.js";
import { JsonlStore } from "./store.js";
import { deriveUsageMetrics, normalizeRecordedCost, normalizeUsage } from "./usage.js";
import {
  asCount,
  asTrimmedString,
  PLUGIN_ID,
  PLUGIN_VERSION,
  RECORD_SCHEMA_VERSION,
  singleLine,
} from "./util.js";

const RATE_KEYS = ["input", "output", "cacheRead", "cacheWrite"];
const PRICING_TTL_MS = 10 * 60 * 1000;
const RUN_START_TTL_MS = 2 * 60 * 60 * 1000;
const DEDUPE_LIMIT = 4096;

function provenanceFor(usage, cost, contextBreakdown) {
  const usageSource = usage ? "provider-reported" : "unavailable";
  const costSource =
    cost.status === "recorded"
      ? "host-recorded-last-call"
      : cost.status === "unavailable"
        ? "unavailable"
        : "local-price-estimate";
  return {
    usage: usageSource,
    timing: "host-measured",
    cost: costSource,
    cacheHitRate: usage ? "derived" : "unavailable",
    context: contextBreakdown
      ? contextBreakdown.attribution === "proportional"
        ? "estimated-chars-scaled"
        : "estimated-chars"
      : "not-recorded",
  };
}

function unavailableCost() {
  return {
    currency: "USD",
    input: null,
    output: null,
    cacheRead: null,
    cacheWrite: null,
    total: null,
    status: "unavailable",
    source: "none",
  };
}

function pickRates(rates) {
  const out = {};
  for (const key of RATE_KEYS) {
    if (typeof rates[key] === "number") out[key] = rates[key];
  }
  if (rates.tiered) out.tiered = true;
  return out;
}

function pruneStartedRuns(map, maxAgeMs, now) {
  for (const [key, value] of map) {
    if (now - (value?.startedAt ?? 0) > maxAgeMs) map.delete(key);
  }
}

/**
 * Builds the hook handlers that turn OpenClaw model events into JSONL records.
 * Handlers are synchronous: they only enqueue a write, so a slow disk can never
 * delay a model turn.
 */
export function createRecorder({ api, cfg, logDir, stateDir, logger }) {
  const store = new JsonlStore({ dir: logDir, logger });
  /** @type {Map<string, { startedAt: number, context: ReturnType<typeof summarizeLlmInput> }>} */
  const runStarts = new Map();
  /** @type {Set<string>} recent record fingerprints, to survive duplicate registration */
  const dedupe = new Set();
  const dedupeQueue = [];
  /** @type {Map<string, { index: ReturnType<typeof buildPricingIndex>, builtAt: number }>} */
  const pricingByAgent = new Map();
  let disposed = false;

  function pricingFor(agentId) {
    const key = agentId || "main";
    const now = Date.now();
    const cached = pricingByAgent.get(key);
    if (cached && now - cached.builtAt < PRICING_TTL_MS) return cached.index;

    let agentDir;
    try {
      agentDir = api.runtime?.agent?.resolveAgentDir?.(api.config, key);
    } catch {
      agentDir = undefined;
    }
    if (!agentDir) agentDir = path.join(stateDir, "agents", key, "agent");

    let index;
    try {
      index = buildPricingIndex({ config: api.config, agentDir, overrides: cfg.pricing });
    } catch (error) {
      logger?.warn?.(`[model-log] pricing index failed: ${error instanceof Error ? error.message : String(error)}`);
      index = buildPricingIndex({ config: api.config, agentDir: undefined, overrides: cfg.pricing });
    }
    pricingByAgent.set(key, { index, builtAt: now });
    return index;
  }

  function rememberFingerprint(fingerprint) {
    if (dedupe.has(fingerprint)) return false;
    dedupe.add(fingerprint);
    dedupeQueue.push(fingerprint);
    while (dedupeQueue.length > DEDUPE_LIMIT) {
      const oldest = dedupeQueue.shift();
      if (oldest !== undefined) dedupe.delete(oldest);
    }
    return true;
  }

  function writeRecord(record) {
    if (disposed) return;
    store.append(record).catch(() => undefined);
  }

  function buildCost(usage, provider, model, resolvedRef, agentId, recordedCost) {
    if (!usage) {
      if (recordedCost) return { ...recordedCost, status: "recorded" };
      return unavailableCost();
    }
    let found;
    try {
      const pricing = pricingFor(agentId);
      found = pricing.lookup(provider, model);
      if (!found && resolvedRef && resolvedRef !== model) found = pricing.lookup(provider, resolvedRef);
    } catch (error) {
      logger?.warn?.(`[model-log] pricing lookup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (found) {
      const computed = computeUsageCost(usage, found.rates);
      if (computed.status !== "unavailable") {
        return { ...computed, source: found.source, rates: pickRates(found.rates) };
      }
    }
    if (recordedCost) return { ...recordedCost, status: "recorded" };
    return unavailableCost();
  }

  function onPrompt(event, ctx) {
    if (disposed) return;
    try {
      const runId = asTrimmedString(event?.runId) || asTrimmedString(ctx?.runId);
      if (!runId) return;
      const existing = runStarts.get(runId);
      runStarts.set(runId, {
        startedAt: existing?.startedAt ?? Date.now(),
        context: summarizeLlmInput(event, { charsPerToken: cfg.charsPerToken }),
      });
      if (runStarts.size > 2000) pruneStartedRuns(runStarts, RUN_START_TTL_MS, Date.now());
    } catch {
      // Observation hooks must never break a turn.
    }
  }

  function onTurn(event, ctx) {
    if (disposed) return;
    try {
      const now = Date.now();
      const usage = normalizeUsage(event?.usage) ?? normalizeUsage(event?.lastAssistant?.usage);
      const provider = asTrimmedString(event?.provider) || asTrimmedString(ctx?.modelProviderId);
      const model = asTrimmedString(event?.model) || asTrimmedString(ctx?.modelId);
      const resolvedRef = asTrimmedString(event?.resolvedRef) || (provider && model ? `${provider}/${model}` : "");
      const runId = asTrimmedString(event?.runId) || asTrimmedString(ctx?.runId) || "";
      const sessionId = asTrimmedString(event?.sessionId) || asTrimmedString(ctx?.sessionId) || "";
      const sessionKey = asTrimmedString(event?.sessionKey) || asTrimmedString(ctx?.sessionKey) || "";
      const agentId = asTrimmedString(ctx?.agentId) || "";
      const runInput = runId ? runStarts.get(runId) : undefined;
      const startedAt = runInput?.startedAt;
      const metrics = deriveUsageMetrics(usage);
      const recordedCost = normalizeRecordedCost(event?.lastAssistant?.usage?.cost);

      const assistantId = asTrimmedString(event?.lastAssistant?.id);
      const fingerprint = `${runId}|${provider}|${model}|${usage?.total ?? "?"}|${assistantId || Math.floor(now / 1000)}`;
      if (!rememberFingerprint(fingerprint)) return;

      const lastAssistantUsage = event?.lastAssistant?.usage;
      const contextUsedTokens =
        asCount(lastAssistantUsage?.contextUsage?.promptTokens) ??
        asCount(lastAssistantUsage?.promptTokens) ??
        null;
      const cost = buildCost(usage, provider, model, resolvedRef, agentId, recordedCost);

      const record = {
        v: RECORD_SCHEMA_VERSION,
        kind: "turn",
        id: randomUUID(),
        ts: new Date(now).toISOString(),
        plugin: { id: PLUGIN_ID, version: PLUGIN_VERSION },
        runId: runId || null,
        sessionId: sessionId || null,
        sessionKey: sessionKey || null,
        agentId: agentId || null,
        channel: asTrimmedString(ctx?.channel) || null,
        trigger: asTrimmedString(ctx?.trigger) || null,
        provider: provider || null,
        model: model || null,
        resolvedRef: resolvedRef || null,
        harnessId: asTrimmedString(event?.harnessId) || null,
        reasoningEffort: asTrimmedString(event?.reasoningEffort) || null,
        fastMode: typeof event?.fastMode === "boolean" ? event.fastMode : null,
        usage: usage ?? null,
        promptTokens: metrics.promptTokens,
        cacheHitRate: metrics.cacheHitRate,
        cacheReadShare: metrics.cacheReadShare,
        cost,
        recordedCost: recordedCost ? { ...recordedCost, scope: "last-call" } : null,
        elapsedMs: startedAt ? Math.max(0, now - startedAt) : null,
        contextTokenBudget: asCount(event?.contextTokenBudget) ?? null,
        contextUsedTokens,
      };

      const contextBreakdown = runInput?.context
        ? buildContextBreakdown(runInput.context, metrics.promptTokens)
        : null;
      if (contextBreakdown) record.contextBreakdown = contextBreakdown;
      record.provenance = provenanceFor(usage, cost, contextBreakdown);

      if (cfg.capturePromptText) {
        const preview = singleLine(event?.prompt, cfg.promptPreviewChars);
        if (preview) record.promptPreview = preview;
      }

      if (runId) runStarts.delete(runId);
      writeRecord(record);
    } catch (error) {
      logger?.warn?.(`[model-log] turn record failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function onCall(event, ctx) {
    if (disposed || !cfg.trackCalls) return;
    try {
      const callId = asTrimmedString(event?.callId);
      const runId = asTrimmedString(event?.runId) || asTrimmedString(ctx?.runId);
      const callFingerprint = `call|${runId}|${callId}|${asCount(event?.durationMs) ?? "?"}|${Math.floor(Date.now() / 1000)}`;
      if (!rememberFingerprint(callFingerprint)) return;

      const record = {
        v: RECORD_SCHEMA_VERSION,
        kind: "call",
        id: randomUUID(),
        ts: new Date().toISOString(),
        plugin: { id: PLUGIN_ID, version: PLUGIN_VERSION },
        runId: runId || null,
        callId: callId || null,
        sessionId: asTrimmedString(event?.sessionId) || asTrimmedString(ctx?.sessionId) || null,
        sessionKey: asTrimmedString(event?.sessionKey) || asTrimmedString(ctx?.sessionKey) || null,
        agentId: asTrimmedString(ctx?.agentId) || null,
        provider: asTrimmedString(event?.provider) || null,
        model: asTrimmedString(event?.model) || null,
        api: asTrimmedString(event?.api) || null,
        transport: asTrimmedString(event?.transport) || null,
        durationMs: asCount(event?.durationMs) ?? null,
        timeToFirstByteMs: asCount(event?.timeToFirstByteMs) ?? null,
        outcome: asTrimmedString(event?.outcome) || null,
        errorCategory: asTrimmedString(event?.errorCategory) || null,
        failureKind: asTrimmedString(event?.failureKind) || null,
        requestPayloadBytes: asCount(event?.requestPayloadBytes) ?? null,
        responseStreamBytes: asCount(event?.responseStreamBytes) ?? null,
        upstreamRequestIdHash: asTrimmedString(event?.upstreamRequestIdHash) || null,
        contextTokenBudget: asCount(event?.contextTokenBudget) ?? null,
        provenance: { timing: "host-measured", outcome: "host-measured", usage: "not-in-call-event" },
      };
      writeRecord(record);
    } catch (error) {
      logger?.warn?.(`[model-log] call record failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const sweep = setInterval(() => {
    pruneStartedRuns(runStarts, RUN_START_TTL_MS, Date.now());
    if (pricingByAgent.size > 32) {
      const now = Date.now();
      for (const [key, value] of pricingByAgent) {
        if (now - value.builtAt > PRICING_TTL_MS) pricingByAgent.delete(key);
      }
    }
  }, 10 * 60 * 1000);
  sweep.unref?.();

  const pruneTimer = setInterval(() => {
    store.prune(cfg.retentionDays).catch(() => undefined);
  }, 24 * 60 * 60 * 1000);
  pruneTimer.unref?.();

  // Startup housekeeping: apply retention without blocking registration.
  store.prune(cfg.retentionDays).catch(() => undefined);

  return {
    handlers: {
      llm_input: onPrompt,
      llm_output: onTurn,
      model_call_ended: onCall,
    },
    async stop() {
      disposed = true;
      clearInterval(sweep);
      clearInterval(pruneTimer);
      await store.flush();
    },
    store,
  };
}
