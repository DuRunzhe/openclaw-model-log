import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildContextBreakdown, summarizeLlmInput } from "../src/context.js";
import { registerModelLogCommand } from "../src/command.js";
import { readPluginConfig } from "../src/config.js";
import { localDateKey } from "../src/util.js";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "model-log-command-"));
  const dir = path.join(root, "logs");
  fs.mkdirSync(dir, { recursive: true });

  const contextBreakdown = buildContextBreakdown(
    summarizeLlmInput({
      systemPrompt: "s".repeat(400),
      prompt: "p".repeat(400),
      tools: [{ name: "exec", description: "t".repeat(400) }],
      historyMessages: [{ role: "user", content: [{ type: "text", text: "h".repeat(400) }] }],
    }),
    1000,
  );

  const records = [
    {
      kind: "turn",
      ts: new Date().toISOString(),
      sessionKey: "agent:main:s1",
      sessionId: "sid-1",
      agentId: "main",
      provider: "deepseek",
      model: "deepseek-flash",
      resolvedRef: "deepseek/deepseek-flash",
      usage: { input: 100, output: 10, cacheRead: 900, cacheWrite: 0, total: 1010 },
      promptTokens: 1000,
      cacheHitRate: 0.9,
      cost: { total: 0.01, status: "complete" },
      contextBreakdown,
    },
    {
      kind: "call",
      ts: new Date().toISOString(),
      sessionKey: "agent:main:s1",
      sessionId: "sid-1",
      agentId: "main",
      provider: "deepseek",
      model: "deepseek-flash",
      durationMs: 500,
      outcome: "completed",
    },
  ];
  fs.writeFileSync(
    path.join(dir, `usage-${localDateKey(new Date())}.jsonl`),
    records.map((record) => JSON.stringify(record)).join("\n") + "\n",
  );
  return { root, dir };
}

function fakeApi() {
  const api = { commands: [], logger: { info() {}, warn() {} } };
  api.registerCommand = (definition) => api.commands.push(definition);
  return api;
}

function commandHandler(api) {
  const command = api.commands.find((entry) => entry.name === "model-log");
  return (args) => command.handler({ args });
}

test("chat command renders summary, sessions, recent, config, and doctor views", async () => {
  const { root, dir } = fixture();
  const api = fakeApi();
  registerModelLogCommand(api, { logDir: dir, cfg: readPluginConfig({}) });
  const run = commandHandler(api);

  const summary = await run("");
  assert.match(summary.text, /Model log/);
  assert.match(summary.text, /Context sent: system/);

  const sessions = await run("sessions");
  assert.match(sessions.text, /Model log sessions/);
  assert.match(sessions.text, /agent:main:s1/);

  const session = await run("sessions agent:main:s1");
  assert.match(session.text, /Context composition/);
  assert.match(session.text, /Tool schemas/);
  assert.match(session.text, /Recent turns/);

  const context = await run("sessions agent:main:s1 context");
  assert.match(context.text, /Context composition/);
  assert.doesNotMatch(context.text, /Recent turns/);

  const recent = await run("recent");
  assert.match(recent.text, /\[P\]|in /);
  const calls = await run("recent calls");
  assert.match(calls.text, /ttfb|ok/);

  const config = await run("config");
  assert.match(config.text, /Current language/);

  const doctor = await run("doctor");
  assert.match(doctor.text, /Model Log doctor/);
  assert.match(doctor.text, /conversation-access/);

  const missing = await run("sessions does-not-exist");
  assert.match(missing.text, /No records for session/);

  fs.rmSync(root, { recursive: true, force: true });
});
