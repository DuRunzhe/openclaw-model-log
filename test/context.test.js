import assert from "node:assert/strict";
import { test } from "node:test";

import {
  aggregateContext,
  buildContextBreakdown,
  summarizeHistory,
  summarizeLlmInput,
} from "../src/context.js";

test("summarizeHistory separates user text, assistant text, tool calls, results, and images", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "a".repeat(40) }, { type: "image", source: { data: "x".repeat(5000) } }] },
    {
      role: "assistant",
      content: [
        { type: "text", text: "b".repeat(30) },
        { type: "toolCall", name: "exec", arguments: { code: "c".repeat(50) } },
      ],
    },
    { role: "toolResult", content: [{ type: "text", text: "d".repeat(70) }, { type: "image", data: "e".repeat(4096) }] },
    { role: "custom", customType: "openclaw.runtime-context", content: "r".repeat(60) },
  ];

  const history = summarizeHistory(messages);
  assert.equal(history.user.messages, 1);
  assert.ok(history.user.chars >= 40);
  assert.ok(history.user.chars < 200);
  assert.equal(history.user.images, 1);
  assert.ok(history.assistant.chars >= 30);
  assert.ok(history.toolCalls.chars >= 50);
  assert.ok(history.toolResults.chars >= 70);
  assert.equal(history.toolResults.images, 1);
  assert.ok(history.runtime.chars >= 60);
  assert.equal(history.runtime.messages, 1);
});

test("summarizeLlmInput measures system prompt, tools, history, and current prompt", () => {
  const summary = summarizeLlmInput(
    {
      systemPrompt: "s".repeat(400),
      prompt: "p".repeat(40),
      tools: [{ name: "exec", description: "t".repeat(76) }],
      historyMessages: [{ role: "user", content: [{ type: "text", text: "h".repeat(40) }] }],
      imagesCount: 2,
    },
    { charsPerToken: 4 },
  );

  const byId = new Map(summary.components.map((entry) => [entry.id, entry]));
  assert.equal(byId.get("system").estimatedTokens, 100);
  assert.equal(byId.get("prompt").estimatedTokens, 10);
  assert.ok(byId.get("tools").estimatedTokens > 0);
  assert.equal(summary.toolCount, 1);
  assert.equal(summary.images, 2);
  assert.equal(summary.messageCount, 1);
  assert.ok(summary.totalChars > 400);
  assert.equal(byId.get("images").estimatedTokens, 0);
});

test("buildContextBreakdown scales estimates to the provider prompt total", () => {
  const summary = summarizeLlmInput({
    systemPrompt: "s".repeat(400),
    prompt: "p".repeat(400),
    tools: [],
    historyMessages: [],
  });
  const breakdown = buildContextBreakdown(summary, 500);

  assert.equal(breakdown.attribution, "proportional");
  assert.equal(breakdown.actualPromptTokens, 500);
  const total = breakdown.components.reduce((sum, entry) => sum + entry.tokens, 0);
  assert.equal(total, 500);
  const shares = breakdown.components.reduce((sum, entry) => sum + (entry.share ?? 0), 0);
  assert.ok(Math.abs(shares - 1) < 0.0001);
  assert.equal(breakdown.components.find((entry) => entry.id === "system").tokens, 250);
  assert.equal(breakdown.components.find((entry) => entry.id === "prompt").tokens, 250);
});

test("buildContextBreakdown keeps estimates when no provider total exists", () => {
  const summary = summarizeLlmInput({ systemPrompt: "s".repeat(400), prompt: "" });
  const breakdown = buildContextBreakdown(summary, null);
  assert.equal(breakdown.attribution, "estimated");
  assert.equal(breakdown.actualPromptTokens, null);
  assert.equal(breakdown.components.find((entry) => entry.id === "system").tokens, 100);
});

test("aggregateContext sums component tokens across turns", () => {
  const summary = summarizeLlmInput({ systemPrompt: "s".repeat(400), prompt: "p".repeat(400) });
  const turn = { contextBreakdown: buildContextBreakdown(summary, 1000) };
  const aggregate = aggregateContext([turn, turn]);

  assert.equal(aggregate.turnsWithContext, 2);
  assert.equal(aggregate.tokens, 2000);
  const system = aggregate.components.find((entry) => entry.id === "system");
  assert.equal(system.tokens, 1000);
  assert.equal(system.share, 0.5);
});
