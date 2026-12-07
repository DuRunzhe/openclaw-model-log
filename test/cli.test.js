import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { runConfig, runRecent, runSession, runSummary } from "../src/cli.js";
import { readPluginConfig } from "../src/config.js";
import { buildContextBreakdown, summarizeLlmInput } from "../src/context.js";
import { localDateKey } from "../src/util.js";

async function capture(fn) {
  const chunks = [];
  const original = process.stdout.write;
  process.stdout.write = (chunk) => {
    chunks.push(String(chunk));
    return true;
  };
  try {
    await fn();
  } finally {
    process.stdout.write = original;
  }
  return chunks.join("");
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "model-log-cli-"));
  const dir = path.join(root, "logs");
  fs.mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString();
  const contextBreakdown = buildContextBreakdown(
    summarizeLlmInput({
      systemPrompt: "s".repeat(400),
      prompt: "p".repeat(40),
      historyMessages: [{ role: "user", content: [{ type: "text", text: "h".repeat(400) }] }],
      tools: [{ name: "exec", description: "t".repeat(400) }],
    }),
    500,
  );
  const records = [
    {
      kind: "turn",
      ts,
      sessionKey: "agent:main:s1",
      sessionId: "sid-1",
      agentId: "main",
      provider: "deepseek",
      model: "deepseek-flash",
      resolvedRef: "deepseek/deepseek-flash",
      usage: { input: 100, output: 10, cacheRead: 400, cacheWrite: 0, total: 510 },
      promptTokens: 500,
      cacheHitRate: 0.8,
      cost: { total: 0.01, status: "complete" },
      contextBreakdown,
      contextUsedTokens: 480,
      contextTokenBudget: 1000,
    },
    {
      kind: "turn",
      ts,
      sessionKey: "agent:main:s2",
      sessionId: "sid-2",
      agentId: "main",
      provider: "deepseek",
      model: "deepseek-flash",
      resolvedRef: "deepseek/deepseek-flash",
      usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, total: 12 },
      promptTokens: 10,
      cacheHitRate: 0,
      cost: { total: 0.001, status: "complete" },
      contextUsedTokens: 10,
      contextTokenBudget: 1000,
    },
    {
      kind: "call",
      ts,
      sessionKey: "agent:main:s1",
      sessionId: "sid-1",
      agentId: "main",
      provider: "deepseek",
      model: "deepseek-flash",
      durationMs: 500,
      timeToFirstByteMs: 100,
      outcome: "completed",
    },
  ];
  fs.writeFileSync(
    path.join(dir, `usage-${localDateKey(new Date())}.jsonl`),
    `${records.map((record) => JSON.stringify(record)).join("\n")}\n`,
  );
  return { root, dir };
}

test("runSession without a key lists candidates when non-interactive or --json", async () => {
  const { root, dir } = fixture();
  const cfg = readPluginConfig({});
  const human = await capture(() =>
    runSession({ logDir: dir, cfg }, undefined, { since: "7d", interactive: false, lang: "zh-CN", currency: "CNY" }),
  );
  assert.match(human, /该范围内的会话/);
  assert.match(human, /agent:main:s1/);
  assert.match(human, /¥/);

  const json = await capture(() =>
    runSession({ logDir: dir, cfg }, undefined, { since: "7d", json: true, lang: "en", currency: "USD" }),
  );
  const parsed = JSON.parse(json);
  assert.equal(parsed.candidates.length, 2);
  assert.equal(parsed.display.currency, "USD");
  assert.equal(parsed.provenance.cost, "local-price-estimate");

  fs.rmSync(root, { recursive: true, force: true });
});

test("runSummary localizes language and converts currency per invocation", async () => {
  const { root, dir } = fixture();
  const cfg = readPluginConfig({});
  const zh = await capture(() => runSummary({ logDir: dir, cfg }, { since: "7d", lang: "zh-CN", currency: "CNY" }));
  assert.match(zh, /模型日志/);
  assert.match(zh, /费用为按本地模型价格估算的 CNY/);
  assert.match(zh, /¥/);
  assert.match(zh, /\[P\]/);
  assert.match(zh, /provider|OpenClaw/);

  const en = await capture(() => runSummary({ logDir: dir, cfg }, { since: "7d", lang: "en", currency: "USD" }));
  assert.match(en, /Model log/);
  assert.match(en, /\$0\.01/);

  fs.rmSync(root, { recursive: true, force: true });
});

test("runSession with a key renders localized context report", async () => {
  const { root, dir } = fixture();
  const cfg = readPluginConfig({});
  const text = await capture(() =>
    runSession({ logDir: dir, cfg }, "agent:main:s1", { since: "7d", lang: "zh-TW", currency: "TWD", contextOnly: true }),
  );
  assert.match(text, /工作階段：agent:main:s1/);
  assert.match(text, /內容組成/);
  assert.match(text, /NT\$/);
  assert.doesNotMatch(text, /最近輪次/);

  fs.rmSync(root, { recursive: true, force: true });
});

test("config command persists language, currency, and rate together", async () => {
  const { root, dir } = fixture();
  const cfg = readPluginConfig({});
  let draft;
  const api = {
    runtime: {
      config: {
        mutateConfigFile: async (params) => {
          draft = {};
          params.mutate(draft);
          return { followUp: { mode: "auto" } };
        },
      },
    },
  };

  const out = await capture(() =>
    runConfig({ logDir: dir, cfg, api }, { lang: "zh-CN", currency: "CNY", rate: "7.3" }),
  );
  assert.match(out, /语言已设置为 zh-CN/);
  assert.match(out, /货币已设置为 CNY/);
  assert.equal(draft.plugins.entries["model-log"].config.language, "zh-CN");
  assert.equal(draft.plugins.entries["model-log"].config.currency, "CNY");
  assert.equal(draft.plugins.entries["model-log"].config.currencyRates.CNY, 7.3);

  const shown = await capture(() => runConfig({ logDir: dir, cfg, api }, { lang: "en" }));
  assert.match(shown, /Configuration updated|Model Log config/);

  fs.rmSync(root, { recursive: true, force: true });
});

test("recent command renders turns and calls", async () => {
  const { root, dir } = fixture();
  const cfg = readPluginConfig({});
  const turns = await capture(() => runRecent({ logDir: dir, cfg }, "turns", { since: "7d", lang: "en" }));
  assert.match(turns, /deepseek\/deepseek-flash/);
  const calls = await capture(() => runRecent({ logDir: dir, cfg }, "calls", { since: "7d", lang: "en" }));
  assert.match(calls, /deepseek\/deepseek-flash/);
  fs.rmSync(root, { recursive: true, force: true });
});
