import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { BillingManager } from "../src/billing.js";
import { formatBillingLine, formatBillingTable } from "../src/billing-format.js";
import { BillingWriter, readBillingLatest } from "../src/billing-store.js";
import { runBilling } from "../src/cli.js";
import { readPluginConfig } from "../src/config.js";
import { createTranslator } from "../src/i18n.js";
import { createMoneyFormatter } from "../src/money.js";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "model-log-billing-"));
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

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

test("BillingManager fetches DeepSeek balance through the provider key", async () => {
  const dir = tempDir();
  const api = {
    config: { models: { providers: { deepseek: { baseUrl: "https://api.deepseek.com" } } } },
    runtime: {
      modelAuth: {
        resolveApiKeyForProvider: async () => ({ apiKey: "sk-deepseek-test" }),
      },
    },
  };
  const cfg = readPluginConfig({ billing: { enabled: false } });
  const calls = [];
  const manager = new BillingManager({
    api,
    cfg,
    logDir: dir,
    env: {},
    fetchImpl: async (url, options) => {
      calls.push({ url, auth: options.headers.Authorization });
      return response(200, {
        is_available: true,
        balance_infos: [{ currency: "CNY", total_balance: "185.52", granted_balance: "5.00", topped_up_balance: "180.52" }],
      });
    },
  });

  const results = await manager.refresh();
  assert.equal(results[0].status, "ok");
  assert.equal(calls[0].url, "https://api.deepseek.com/user/balance");
  assert.equal(calls[0].auth, "Bearer sk-deepseek-test");
  const latest = readBillingLatest(dir);
  assert.equal(latest.length, 1);
  assert.equal(latest[0].provider, "deepseek");
  assert.equal(latest[0].balance, 185.52);
  assert.equal(latest[0].currency, "CNY");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("BillingManager sums OpenAI organization costs with an admin key", async () => {
  const dir = tempDir();
  const api = { config: { models: { providers: {} } }, runtime: {} };
  const cfg = readPluginConfig({ billing: { enabled: false } });
  const manager = new BillingManager({
    api,
    cfg,
    logDir: dir,
    env: { OPENAI_ADMIN_KEY: "admin-test" },
    fetchImpl: async () =>
      response(200, {
        object: "page",
        data: [
          { results: [{ amount: { value: 0.06, currency: "usd" } }] },
          { results: [{ amount: { value: 0.04, currency: "usd" } }] },
        ],
        has_more: false,
      }),
  });

  const results = await manager.refresh({ providers: ["openai"] });
  assert.equal(results[0].status, "ok");
  const latest = readBillingLatest(dir);
  assert.equal(latest[0].provider, "openai");
  assert.equal(latest[0].billingKind, "cost");
  assert.equal(latest[0].spend, 0.1);
  assert.equal(latest[0].currency, "USD");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("BillingManager reports missing keys and HTTP errors without writing secrets", async () => {
  // Synthetic values only; these are not real credentials.

  const dir = tempDir();
  const api = {
    config: { models: { providers: { deepseek: { baseUrl: "https://api.deepseek.com" } } } },
    runtime: { modelAuth: { resolveApiKeyForProvider: async () => undefined } },
  };
  const cfg = readPluginConfig({ billing: { enabled: false } });
  const missing = new BillingManager({ api, cfg, logDir: dir, env: {}, fetchImpl: async () => response(500, {}) });
  const missingResults = await missing.refresh();
  assert.equal(missingResults[0].status, "missing-key");
  assert.deepEqual(readBillingLatest(dir), []);

  const failing = new BillingManager({
    api: {
      config: api.config,
      runtime: { modelAuth: { resolveApiKeyForProvider: async () => ({ apiKey: "sk-secret-value" }) } },
    },
    cfg,
    logDir: dir,
    env: {},
    fetchImpl: async () => response(401, { error: { message: "bad key sk-secret-value" } }),
  });
  const failures = await failing.refresh();
  assert.equal(failures[0].status, "error");
  const latest = readBillingLatest(dir);
  assert.equal(latest[0].status, "error");
  assert.doesNotMatch(latest[0].error, /sk-secret-value/);
  assert.match(latest[0].error, /sk-\*\*\*/);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("billing formatting exposes [O] and official amounts", async () => {
  const dir = tempDir();
  const writer = new BillingWriter({ dir, logger: undefined });
  await writer.append({
    kind: "billing",
    ts: new Date().toISOString(),
    provider: "deepseek",
    source: "deepseek-balance",
    status: "ok",
    billingKind: "balance",
    currency: "CNY",
    balance: 185.52,
  });
  await writer.append({
    kind: "billing",
    ts: new Date().toISOString(),
    provider: "openai",
    source: "openai-org-cost",
    status: "ok",
    billingKind: "cost",
    currency: "USD",
    spend: 1.2,
    periodDays: 30,
  });
  await writer.flush();
  const snapshots = readBillingLatest(dir);
  const t = createTranslator("en");
  const money = createMoneyFormatter({ currency: "USD", rates: { USD: 1 } });
  const line = formatBillingLine(snapshots, t);
  assert.match(line, /Official \[O\]/);
  assert.match(line, /deepseek/);
  assert.match(line, /¥185\.52 CNY/);
  const table = formatBillingTable(snapshots, t);
  assert.match(table, /\[O\]/);
  assert.match(table, /\$1\.20 USD/);

  const out = await capture(() =>
    runBilling({ logDir: dir, cfg: readPluginConfig({}) }, { lang: "en", currency: "USD" }),
  );
  assert.match(out, /Official provider billing/);
  assert.match(out, /deepseek/);
  assert.match(out, /\[O\]/);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("BillingManager reads OpenRouter credits", async () => {
  const dir = tempDir();
  const api = {
    config: { models: { providers: { openrouter: { baseUrl: "https://openrouter.ai/api/v1" } } } },
    runtime: { modelAuth: { resolveApiKeyForProvider: async () => ({ apiKey: "or-test" }) } },
  };
  const cfg = readPluginConfig({ billing: { enabled: false } });
  const manager = new BillingManager({
    api,
    cfg,
    logDir: dir,
    env: {},
    fetchImpl: async () => response(200, { data: { total_credits: 50, total_usage: 12.5 } }),
  });
  const results = await manager.refresh({ providers: ["openrouter"] });
  assert.equal(results[0].status, "ok");
  const latest = readBillingLatest(dir);
  assert.equal(latest[0].billingKind, "credits");
  assert.equal(latest[0].balance, 37.5);
  assert.equal(latest[0].usage, 12.5);
  fs.rmSync(dir, { recursive: true, force: true });
});
