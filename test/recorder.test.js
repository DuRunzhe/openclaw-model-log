import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { readPluginConfig } from "../src/config.js";
import { createRecorder } from "../src/recorder.js";
import { readRecords } from "../src/store.js";

function setup({ capturePromptText = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "model-log-recorder-"));
  const agentDir = path.join(root, "agents", "main", "agent");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        deepseek: {
          models: [
            {
              id: "deepseek-flash",
              cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
            },
          ],
        },
      },
    }),
  );

  const api = {
    config: { models: { providers: {} } },
    runtime: { agent: { resolveAgentDir: () => agentDir } },
    logger: { warn() {}, info() {} },
  };
  const cfg = readPluginConfig({ capturePromptText, promptPreviewChars: 10 });
  const logDir = path.join(root, "logs");
  const recorder = createRecorder({ api, cfg, logDir, stateDir: root, logger: api.logger });
  return { root, logDir, recorder };
}

test("llm_output records usage, cache rate, cost, and elapsed time", async () => {
  const { root, logDir, recorder } = setup();

  recorder.handlers.llm_input({ runId: "run-1" }, { agentId: "main" });
  recorder.handlers.llm_output(
    {
      runId: "run-1",
      sessionId: "session-1",
      sessionKey: "agent:main:main",
      provider: "deepseek",
      model: "deepseek-flash",
      resolvedRef: "deepseek/deepseek-flash",
      reasoningEffort: "high",
      usage: { input: 1437, output: 273, cacheRead: 588928, cacheWrite: 0, total: 590638 },
      lastAssistant: { usage: { cost: { total: 0.99 }, contextUsage: { promptTokens: 1234 } } },
      prompt: "a secret prompt",
    },
    { agentId: "main", sessionKey: "agent:main:main", channel: "webchat" },
  );
  await recorder.store.flush();

  const { records } = readRecords(logDir, { sinceMs: 0 });
  const turn = records.find((record) => record.kind === "turn");
  assert.ok(turn);
  assert.equal(turn.provider, "deepseek");
  assert.equal(turn.model, "deepseek-flash");
  assert.equal(turn.usage.input, 1437);
  assert.equal(turn.promptTokens, 590365);
  assert.equal(turn.cacheHitRate, 0.997566);
  assert.equal(turn.contextUsedTokens, 1234);
  assert.equal(turn.provenance.usage, "provider-reported");
  assert.equal(turn.provenance.cost, "local-price-estimate");
  assert.equal(turn.provenance.timing, "host-measured");
  assert.equal(turn.cost.total, 0.004292268);
  assert.equal(turn.cost.source, "agent-models-json");
  assert.equal(turn.cost.status, "complete");
  assert.equal(turn.cost.rates.cacheRead, 0.006);
  assert.equal(turn.recordedCost.total, 0.99);
  assert.equal(typeof turn.elapsedMs, "number");
  assert.equal(turn.promptPreview, undefined);
  assert.equal(turn.agentId, "main");
  assert.equal(turn.channel, "webchat");

  await recorder.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test("model_call_ended records latency and outcome", async () => {
  const { root, logDir, recorder } = setup();

  recorder.handlers.model_call_ended(
    {
      runId: "run-2",
      callId: "call-1",
      provider: "deepseek",
      model: "deepseek-flash",
      api: "openai-completions",
      transport: "sse",
      durationMs: 1234,
      timeToFirstByteMs: 420,
      outcome: "error",
      errorCategory: "timeout",
      failureKind: "timeout",
      requestPayloadBytes: 2048,
      responseStreamBytes: 0,
      upstreamRequestIdHash: "abc123",
    },
    { agentId: "main", sessionKey: "s" },
  );
  await recorder.store.flush();

  const { records } = readRecords(logDir, { sinceMs: 0 });
  const call = records.find((record) => record.kind === "call");
  assert.ok(call);
  assert.equal(call.callId, "call-1");
  assert.equal(call.durationMs, 1234);
  assert.equal(call.timeToFirstByteMs, 420);
  assert.equal(call.outcome, "error");
  assert.equal(call.errorCategory, "timeout");
  assert.equal(call.requestPayloadBytes, 2048);
  assert.equal(call.agentId, "main");
  assert.equal(call.provenance.timing, "host-measured");

  await recorder.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test("prompt previews stay opt-in and are truncated", async () => {
  const { root, logDir, recorder } = setup({ capturePromptText: true });

  recorder.handlers.llm_output(
    {
      runId: "run-3",
      provider: "deepseek",
      model: "deepseek-flash",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 },
      prompt: "  hello\n\nworld   this is a much longer prompt  ",
    },
    { agentId: "main" },
  );
  await recorder.store.flush();

  const { records } = readRecords(logDir, { sinceMs: 0 });
  const turn = records.find((record) => record.kind === "turn");
  assert.equal(turn.promptPreview, "hello wor…");

  await recorder.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test("unpriced models fall back to host-recorded cost, otherwise unavailable", async () => {
  const { root, logDir, recorder } = setup();

  recorder.handlers.llm_output(
    {
      runId: "run-4",
      provider: "unknown",
      model: "mystery",
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
      lastAssistant: { usage: { cost: { input: 0.1, output: 0.2, total: 0.3 } } },
    },
    { agentId: "main" },
  );
  recorder.handlers.llm_output(
    {
      runId: "run-5",
      provider: "unknown",
      model: "mystery-2",
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
    },
    { agentId: "main" },
  );
  await recorder.store.flush();

  const { records } = readRecords(logDir, { sinceMs: 0 });
  const turns = records.filter((record) => record.kind === "turn");
  const recorded = turns.find((record) => record.runId === "run-4");
  const unavailable = turns.find((record) => record.runId === "run-5");
  assert.equal(recorded.cost.total, 0.3);
  assert.equal(recorded.cost.status, "recorded");
  assert.equal(unavailable.cost.total, null);
  assert.equal(unavailable.cost.status, "unavailable");

  await recorder.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test("llm_input context composition is attached to the turn and scaled to prompt tokens", async () => {
  const { root, logDir, recorder } = setup();

  recorder.handlers.llm_input(
    {
      runId: "run-context",
      provider: "deepseek",
      model: "deepseek-flash",
      systemPrompt: "s".repeat(400),
      prompt: "p".repeat(400),
      historyMessages: [{ role: "user", content: [{ type: "text", text: "h".repeat(400) }] }],
      imagesCount: 0,
      tools: [{ name: "exec", description: "t".repeat(400) }],
    },
    { agentId: "main" },
  );
  recorder.handlers.llm_output(
    {
      runId: "run-context",
      provider: "deepseek",
      model: "deepseek-flash",
      usage: { input: 100, output: 10, cacheRead: 900, cacheWrite: 0, total: 1010 },
    },
    { agentId: "main" },
  );
  await recorder.store.flush();

  const { records } = readRecords(logDir, { sinceMs: 0 });
  const turn = records.find((record) => record.kind === "turn");
  assert.ok(turn.contextBreakdown);
  assert.equal(turn.contextBreakdown.source, "llm_input");
  assert.equal(turn.contextBreakdown.actualPromptTokens, 1000);
  const total = turn.contextBreakdown.components.reduce((sum, entry) => sum + entry.tokens, 0);
  assert.equal(total, 1000);
  assert.ok(turn.contextBreakdown.components.some((entry) => entry.id === "history.user"));
  assert.ok(turn.contextBreakdown.components.some((entry) => entry.id === "tools" && entry.tokens > 0));

  await recorder.stop();
  fs.rmSync(root, { recursive: true, force: true });
});
