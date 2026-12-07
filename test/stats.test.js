import assert from "node:assert/strict";
import { test } from "node:test";

import { buildContextBreakdown, summarizeLlmInput } from "../src/context.js";
import { parseSince, sessionReport, summarize, summarizeSessions } from "../src/stats.js";

test("parseSince accepts relative, calendar, and all ranges", () => {
  const now = new Date(2026, 10, 29, 22, 0, 0).getTime();
  assert.equal(parseSince("24h", now), now - 24 * 60 * 60 * 1000);
  assert.equal(parseSince("90m", now), now - 90 * 60 * 1000);
  assert.equal(parseSince("2w", now), now - 2 * 7 * 24 * 60 * 60 * 1000);
  assert.equal(parseSince("today", now), new Date(2026, 10, 29).getTime());
  assert.equal(parseSince("2026-11-01", now), new Date(2026, 10, 1).getTime());
  assert.equal(parseSince("all", now), 0);
  assert.throws(() => parseSince("nope", now), /Invalid --since/);
  assert.throws(() => parseSince("2026-02-31", now), /Invalid --since/);
});

test("summarize groups turns and calls, computes cache rate and latency", () => {
  const ts = "2026-11-29T10:00:00.000Z";
  const records = [
    {
      kind: "turn",
      ts,
      provider: "deepseek",
      model: "deepseek-flash",
      usage: { input: 100, output: 50, cacheRead: 900, cacheWrite: 0, total: 1050 },
      cost: { total: 0.01 },
      cacheHitRate: 0.9,
    },
    {
      kind: "turn",
      ts,
      provider: "deepseek",
      model: "deepseek-flash",
      usage: { input: 200, output: 100, cacheRead: 800, cacheWrite: 0, total: 1100 },
      cost: { total: 0.02 },
    },
    {
      kind: "turn",
      ts,
      provider: "other",
      model: "unpriced",
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, total: 20 },
      cost: { total: null, status: "unavailable" },
    },
    { kind: "call", ts, provider: "deepseek", model: "deepseek-flash", durationMs: 1000, timeToFirstByteMs: 300, outcome: "completed" },
    { kind: "call", ts, provider: "deepseek", model: "deepseek-flash", durationMs: 3000, timeToFirstByteMs: 500, outcome: "error" },
  ];

  const result = summarize(records, { by: "model", sinceMs: 0, now: 123 });
  assert.equal(result.counts.turns, 3);
  assert.equal(result.counts.calls, 2);
  assert.equal(result.counts.errors, 1);
  assert.equal(result.counts.unpricedTurns, 1);

  const flash = result.rows.find((row) => row.key === "deepseek/deepseek-flash");
  assert.equal(flash.turns, 2);
  assert.equal(flash.input, 300);
  assert.equal(flash.output, 150);
  assert.equal(flash.cacheRead, 1700);
  assert.equal(flash.totalTokens, 2150);
  assert.equal(flash.cost, 0.03);
  assert.equal(flash.calls, 2);
  assert.equal(flash.errors, 1);
  assert.equal(flash.p50DurationMs, 1000);
  assert.equal(flash.p95DurationMs, 3000);
  assert.equal(flash.cacheHitRate, 1700 / 2000);

  assert.equal(result.totals.cost, 0.03);
  assert.equal(result.totals.unpricedTurns, 1);
});

test("summarize can group by provider and day", () => {
  const records = [
    { kind: "turn", ts: "2026-11-28T23:00:00", provider: "a", model: "x", usage: { input: 1 }, cost: { total: 1 } },
    { kind: "turn", ts: "2026-11-29T01:00:00", provider: "a", model: "y", usage: { input: 2 }, cost: { total: 2 } },
  ];
  const byProvider = summarize(records, { by: "provider", now: 1 });
  assert.equal(byProvider.rows.length, 1);
  assert.equal(byProvider.rows[0].key, "a");
  assert.equal(byProvider.rows[0].turns, 2);

  const byDay = summarize(records, { by: "day", now: 1 });
  assert.deepEqual(
    byDay.rows.map((row) => row.key).sort(),
    ["2026-11-28", "2026-11-29"],
  );
});


function contextBreakdown() {
  return buildContextBreakdown(
    summarizeLlmInput({
      systemPrompt: "s".repeat(400),
      prompt: "p".repeat(400),
      historyMessages: [{ role: "user", content: [{ type: "text", text: "h".repeat(400) }] }],
    }),
    1000,
  );
}

test("summarizeSessions rolls up tokens, cache, cost, and context per session", () => {
  const ts = "2026-11-29T10:00:00.000Z";
  const records = [
    {
      kind: "turn",
      ts,
      sessionKey: "agent:main:a",
      sessionId: "sa",
      agentId: "main",
      provider: "deepseek",
      model: "deepseek-flash",
      usage: { input: 100, output: 10, cacheRead: 900, cacheWrite: 0, total: 1010 },
      cost: { total: 0.01 },
      contextBreakdown: contextBreakdown(),
      contextUsedTokens: 900,
      contextTokenBudget: 1000,
    },
    {
      kind: "turn",
      ts,
      sessionKey: "agent:main:a",
      sessionId: "sa",
      agentId: "main",
      provider: "deepseek",
      model: "deepseek-flash",
      usage: { input: 200, output: 20, cacheRead: 800, cacheWrite: 0, total: 1020 },
      cost: { total: 0.02 },
      contextBreakdown: contextBreakdown(),
      contextUsedTokens: 800,
      contextTokenBudget: 1000,
    },
    {
      kind: "turn",
      ts,
      sessionKey: "agent:main:b",
      sessionId: "sb",
      agentId: "main",
      provider: "hongmacc",
      model: "opus-4",
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
      cost: { total: null },
    },
    { kind: "call", ts, sessionKey: "agent:main:a", sessionId: "sa", provider: "deepseek", model: "deepseek-flash", durationMs: 500, outcome: "completed" },
    { kind: "call", ts, sessionKey: "agent:main:a", sessionId: "sa", provider: "deepseek", model: "deepseek-flash", durationMs: 1500, outcome: "error" },
  ];

  const result = summarizeSessions(records, { sinceMs: 0, now: 123 });
  assert.equal(result.rows.length, 2);
  assert.equal(result.totals.sessions, 2);
  assert.equal(result.totals.turns, 3);

  const sessionA = result.rows.find((row) => row.key === "agent:main:a");
  assert.equal(sessionA.turns, 2);
  assert.equal(sessionA.input, 300);
  assert.equal(sessionA.cacheRead, 1700);
  assert.equal(sessionA.cacheHitRate, 1700 / 2000);
  assert.equal(sessionA.cost, 0.03);
  assert.equal(sessionA.calls, 2);
  assert.equal(sessionA.errors, 1);
  assert.equal(sessionA.p50DurationMs, 500);
  assert.equal(sessionA.p95DurationMs, 1500);
  assert.equal(sessionA.context.turnsWithContext, 2);
  assert.equal(sessionA.context.tokens, 2000);
  assert.equal(sessionA.contextWindow.usedTokens, 900);
  assert.equal(sessionA.contextWindow.budgetTokens, 1000);
  assert.equal(sessionA.contextWindow.usedPct, 0.9);

  const sessionB = result.rows.find((row) => row.key === "agent:main:b");
  assert.equal(sessionB.unpricedTurns, 1);
  assert.equal(sessionB.context.turnsWithContext, 0);
  assert.equal(sessionB.contextWindow.usedTokens, null);

  assert.equal(result.totals.context.tokens, 2000);
  assert.equal(result.totals.unpricedTurns, 1);
});

test("sessionReport returns one session with recent turns and context", () => {
  const records = [
    {
      kind: "turn",
      ts: "2026-11-29T10:00:00.000Z",
      sessionKey: "agent:main:a",
      sessionId: "sa",
      provider: "deepseek",
      model: "deepseek-flash",
      usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, total: 11 },
      cost: { total: 0.001 },
      contextBreakdown: contextBreakdown(),
    },
    {
      kind: "turn",
      ts: "2026-11-29T11:00:00.000Z",
      sessionKey: "agent:main:a",
      sessionId: "sa",
      provider: "deepseek",
      model: "deepseek-flash",
      usage: { input: 20, output: 2, cacheRead: 0, cacheWrite: 0, total: 22 },
      cost: { total: 0.002 },
      contextBreakdown: contextBreakdown(),
    },
  ];

  const report = sessionReport(records, "agent:main:a", { limit: 1 });
  assert.ok(report);
  assert.equal(report.session.turns, 2);
  assert.equal(report.recentTurns.length, 1);
  assert.equal(report.recentTurns[0].ts, "2026-11-29T11:00:00.000Z");
  assert.equal(report.context.turnsWithContext, 2);

  assert.equal(sessionReport(records, "nope"), null);
});

test("summarize includes aggregated context totals", () => {
  const records = [
    {
      kind: "turn",
      ts: "2026-11-29T10:00:00.000Z",
      provider: "deepseek",
      model: "deepseek-flash",
      usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, total: 11 },
      cost: { total: 0.001 },
      contextBreakdown: contextBreakdown(),
    },
  ];
  const result = summarize(records, { by: "model", now: 1 });
  assert.equal(result.context.turnsWithContext, 1);
  assert.equal(result.context.tokens, 1000);
});
