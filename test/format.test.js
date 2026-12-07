import assert from "node:assert/strict";
import { test } from "node:test";

import { formatDoctorReport } from "../src/doctor.js";
import { formatSessionReport, formatSessions, formatSummary } from "../src/format.js";
import { createTranslator } from "../src/i18n.js";
import { createMoneyFormatter } from "../src/money.js";
import { displayWidth, padEndDisplay, truncateDisplay } from "../src/width.js";

test("display width accounts for CJK characters", () => {
  assert.equal(displayWidth("模型"), 4);
  assert.equal(displayWidth("agent:main"), 10);
  assert.equal(padEndDisplay("模型", 6), "模型  ");
  assert.equal(truncateDisplay("agent:main:very-long-session", 12), "agent:main:…");
});

function summaryResult() {
  const totals = {
    turns: 1,
    input: 100,
    output: 10,
    cacheRead: 900,
    cacheWrite: 0,
    totalTokens: 1010,
    cost: 0.01,
    pricedTurns: 1,
    unpricedTurns: 0,
    calls: 1,
    errors: 0,
    p50DurationMs: 500,
    p95DurationMs: 500,
    cacheHitRate: 0.9,
    context: null,
  };
  return {
    sinceMs: Date.now() - 86_400_000,
    untilMs: Date.now(),
    by: "model",
    rows: [{ ...totals, key: "deepseek/deepseek-flash" }],
    totals,
    counts: { turns: 1, calls: 1, errors: 0, unpricedTurns: 0 },
    context: { turnsWithContext: 0, components: [] },
  };
}

test("formatSummary localizes headers and converts cost", () => {
  const text = formatSummary(summaryResult(), {
    t: createTranslator("zh-CN"),
    money: createMoneyFormatter({ currency: "CNY", rates: { CNY: 7.2 } }),
    sinceLabel: "24h",
  });
  assert.match(text, /模型日志/);
  assert.match(text, /模型/);
  assert.match(text, /费用/);
  assert.match(text, /¥0\.0720/);
  assert.match(text, /\[M\]/);
  assert.match(text, /CNY/);
  assert.match(text, /\[P\]/);
  assert.match(text, /\[E\]/);
  assert.match(text, /OpenClaw/);
});

test("formatSessions localizes labels", () => {
  const result = summaryResult();
  result.totals.sessions = 1;
  result.rows = [{ ...result.rows[0], context: { turnsWithContext: 1, tokens: 1000, components: [] } }];
  result.context = { turnsWithContext: 1, tokens: 1000, components: [] };
  const text = formatSessions(result, {
    t: createTranslator("zh-CN"),
    money: createMoneyFormatter({ currency: "CNY", rates: { CNY: 7.2 } }),
    sinceLabel: "7d",
  });
  assert.match(text, /模型日志 · 会话/);
  assert.match(text, /工作阶段|会话/);
  assert.match(text, /费用/);
});

test("formatSessionReport localizes context composition", () => {
  const text = formatSessionReport(
    {
      session: {
        key: "agent:main:s1",
        agentId: "main",
        models: ["deepseek/deepseek-flash"],
        turns: 1,
        calls: 1,
        errors: 0,
        firstTs: new Date(Date.now() - 1000).toISOString(),
        lastTs: new Date().toISOString(),
        input: 100,
        output: 10,
        cacheRead: 900,
        cacheWrite: 0,
        cacheHitRate: 0.9,
        cost: 0.01,
        unpricedTurns: 0,
        contextWindow: { usedTokens: 500, budgetTokens: 1000, usedPct: 0.5 },
      },
      context: {
        turnsWithContext: 1,
        images: 0,
        components: [
          { id: "system", label: "System prompt", chars: 400, tokens: 500, share: 1 },
        ],
      },
      recentTurns: [],
    },
    { t: createTranslator("zh-TW"), money: createMoneyFormatter({ currency: "TWD", rates: { TWD: 32 } }) },
  );
  assert.match(text, /工作階段：agent:main:s1/);
  assert.match(text, /內容組成/);
  assert.match(text, /系統提示詞/);
  assert.match(text, /內容視窗/);
  assert.match(text, /NT\$/);
  assert.match(text, /\[C\]/);
});

test("formatDoctorReport localizes checks and warnings", () => {
  const report = {
    pluginVersion: "0.3.0",
    logDir: "/tmp/model-log",
    checks: [
      { id: "plugin.enabled", ok: true, detail: "enabled" },
      { id: "plugin.conversationAccess", ok: true, detail: "allowed" },
      { id: "records.recent", ok: true, detail: "1 turn" },
    ],
    warnings: [],
    stats: {
      turns: 1,
      calls: 1,
      errors: 0,
      unpricedTurns: 0,
      cacheHitRate: 0.9,
      cost: 0.01,
      contextTurns: 1,
      lastTs: new Date().toISOString(),
      files: 1,
      bytes: 1024,
    },
  };
  const text = formatDoctorReport(report, {
    t: createTranslator("zh-CN"),
    money: createMoneyFormatter({ currency: "CNY", rates: { CNY: 7.2 } }),
    sinceLabel: "7d",
  });
  assert.match(text, /模型日志自检/);
  assert.match(text, /检查项/);
  assert.match(text, /没有警告/);
  assert.match(text, /¥0\.0720/);
  assert.match(text, /\[M\]/);
});
