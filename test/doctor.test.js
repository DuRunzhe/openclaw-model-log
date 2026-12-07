import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildContextBreakdown, summarizeLlmInput } from "../src/context.js";
import { collectDoctorReport, formatDoctorReport } from "../src/doctor.js";
import { readPluginConfig } from "../src/config.js";
import { localDateKey } from "../src/util.js";

function workspace({ access = true, withRecord = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "model-log-doctor-"));
  const dir = path.join(root, "logs");
  if (withRecord) {
    fs.mkdirSync(dir, { recursive: true });
    const contextBreakdown = buildContextBreakdown(
      summarizeLlmInput({ systemPrompt: "s".repeat(400), prompt: "p".repeat(40) }),
      500,
    );
    const record = {
      kind: "turn",
      ts: new Date().toISOString(),
      sessionKey: "agent:main:s1",
      sessionId: "sid-1",
      agentId: "main",
      provider: "deepseek",
      model: "deepseek-flash",
      usage: { input: 100, output: 10, cacheRead: 400, cacheWrite: 0, total: 510 },
      promptTokens: 500,
      cacheHitRate: 0.8,
      cost: { total: 0.01, status: "complete" },
      contextBreakdown,
    };
    fs.writeFileSync(
      path.join(dir, `usage-${localDateKey(new Date())}.jsonl`),
      `${JSON.stringify(record)}\n`,
    );
  }
  const config = {
    plugins: {
      entries: {
        "model-log": {
          enabled: true,
          hooks: { allowConversationAccess: access },
        },
      },
    },
  };
  return { root, dir, config };
}

test("doctor reports a healthy install with recent records", () => {
  const { root, dir, config } = workspace();
  const report = collectDoctorReport({
    logDir: dir,
    pluginConfig: readPluginConfig({}),
    config,
    sinceMs: Date.now() - 86_400_000,
  });

  assert.equal(report.ok, true);
  assert.equal(report.stats.turns, 1);
  assert.equal(report.stats.contextTurns, 1);
  assert.equal(report.stats.unpricedTurns, 0);
  assert.equal(report.checks.find((check) => check.id === "plugin.conversationAccess").ok, true);
  assert.equal(report.warnings.length, 0);

  const text = formatDoctorReport(report, { sinceLabel: "24h" });
  assert.match(text, /Model Log doctor/);
  assert.match(text, /No warnings/);

  fs.rmSync(root, { recursive: true, force: true });
});

test("doctor flags blocked hooks, missing records, and unpriced turns", () => {
  const { root, dir, config } = workspace({ access: false, withRecord: false });
  const report = collectDoctorReport({
    logDir: dir,
    pluginConfig: readPluginConfig({}),
    config,
    sinceMs: Date.now() - 86_400_000,
  });

  assert.equal(report.ok, false);
  const codes = report.warnings.map((warning) => warning.code);
  assert.ok(codes.includes("conversation-access"));
  assert.ok(codes.includes("no-records"));
  assert.ok(codes.includes("log-dir-not-writable") === false);
  const text = formatDoctorReport(report);
  assert.match(text, /fix: openclaw config set plugins\.entries\.model-log\.hooks\.allowConversationAccess true/);

  fs.rmSync(root, { recursive: true, force: true });
});
