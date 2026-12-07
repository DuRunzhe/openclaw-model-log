import { normalizeCurrency } from "./money.js";
import { BillingWriter, readBillingLatest } from "./billing-store.js";
import { PLUGIN_ID, PLUGIN_VERSION, asCount } from "./util.js";

const DAY_MS = 86_400_000;
const DEFAULT_BASE_URLS = {
  deepseek: "https://api.deepseek.com",
  moonshot: "https://api.moonshot.cn/v1",
  openrouter: "https://openrouter.ai/api/v1",
};
const ADMIN_KEYS = {
  openai: ["OPENAI_ADMIN_KEY", "OPENAI_ADMIN_API_KEY"],
  anthropic: ["ANTHROPIC_ADMIN_KEY", "ANTHROPIC_ADMIN_API_KEY"],
};
const PROVIDER_ENV_KEYS = {
  deepseek: ["DEEPSEEK_API_KEY"],
  moonshot: ["MOONSHOT_API_KEY", "KIMI_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
};
const ADAPTERS = {
  deepseek: { kind: "balance", source: "deepseek-balance", fetch: fetchDeepSeek },
  moonshot: { kind: "balance", source: "moonshot-balance", fetch: fetchMoonshot },
  openrouter: { kind: "credits", source: "openrouter-credits", fetch: fetchOpenRouter },
  openai: { kind: "cost", source: "openai-org-cost", fetch: fetchOpenAI },
  anthropic: { kind: "cost", source: "anthropic-cost-report", fetch: fetchAnthropic },
};

function numeric(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function currencyCode(value, fallback = "USD") {
  const normalized = normalizeCurrency(value);
  return normalized ?? (typeof value === "string" && value.trim() ? value.trim().toUpperCase() : fallback);
}

function redact(text) {
  return String(text ?? "")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-***")
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi, "Bearer ***")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .slice(0, 220);
}

async function requestJson(fetchImpl, url, { headers = {}, timeoutMs = 8000 } = {}) {
  const signal = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined;
  let response;
  try {
    response = await fetchImpl(url, { method: "GET", headers, signal });
  } catch (error) {
    throw new Error(redact(error instanceof Error ? error.message : String(error)));
  }
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = {};
  }
  if (!response.ok) {
    const detail = body?.error?.message ?? body?.message ?? body?.error ?? "";
    throw new Error(redact(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`));
  }
  return body;
}

function trimBase(value, fallback) {
  const base = typeof value === "string" && value.trim() ? value.trim() : fallback;
  return base.replace(/\/+$/u, "");
}

function joinPath(base, suffix) {
  return `${trimBase(base)}${suffix.startsWith("/") ? "" : "/"}${suffix}`;
}

async function fetchDeepSeek({ fetchImpl, timeoutMs, baseUrl, apiKey }) {
  const body = await requestJson(fetchImpl, joinPath(baseUrl, "/user/balance"), {
    headers: { Authorization: `Bearer ${apiKey}` },
    timeoutMs,
  });
  const infos = Array.isArray(body?.balance_infos) ? body.balance_infos : [];
  const snapshots = infos.map((info) => ({
    provider: "deepseek",
    source: "deepseek-balance",
    kind: "balance",
    currency: currencyCode(info?.currency, "CNY"),
    balance: numeric(info?.total_balance),
    grantedBalance: numeric(info?.granted_balance),
    toppedUpBalance: numeric(info?.topped_up_balance),
    available: body?.is_available,
  }));
  if (snapshots.length === 0) throw new Error("balance_infos missing");
  return snapshots;
}

async function fetchMoonshot({ fetchImpl, timeoutMs, baseUrl, apiKey }) {
  const body = await requestJson(fetchImpl, joinPath(baseUrl, "/users/me/balance"), {
    headers: { Authorization: `Bearer ${apiKey}` },
    timeoutMs,
  });
  const data = body?.data;
  if (!data || typeof data !== "object") throw new Error("data missing");
  return [
    {
      provider: "moonshot",
      source: "moonshot-balance",
      kind: "balance",
      currency: "USD",
      balance: numeric(data.available_balance),
      voucherBalance: numeric(data.voucher_balance),
      cashBalance: numeric(data.cash_balance),
    },
  ];
}

async function fetchOpenRouter({ fetchImpl, timeoutMs, baseUrl, apiKey }) {
  const body = await requestJson(fetchImpl, joinPath(baseUrl, "/credits"), {
    headers: { Authorization: `Bearer ${apiKey}` },
    timeoutMs,
  });
  const data = body?.data;
  if (!data || typeof data !== "object") throw new Error("data missing");
  const credits = numeric(data.total_credits);
  const usage = numeric(data.total_usage);
  return [
    {
      provider: "openrouter",
      source: "openrouter-credits",
      kind: "credits",
      currency: "USD",
      credits,
      usage,
      balance: credits !== undefined && usage !== undefined ? credits - usage : undefined,
    },
  ];
}

async function fetchOpenAI({ fetchImpl, timeoutMs, adminKey, now }) {
  const start = Math.floor((now - 30 * DAY_MS) / 1000);
  const base = `https://api.openai.com/v1/organization/costs?start_time=${start}&bucket_width=1d&limit=31`;
  let url = base;
  let total = 0;
  let currency = "USD";
  for (let page = 0; page < 5; page += 1) {
    const body = await requestJson(fetchImpl, url, {
      headers: { Authorization: `Bearer ${adminKey}` },
      timeoutMs,
    });
    const buckets = Array.isArray(body?.data) ? body.data : [];
    for (const bucket of buckets) {
      for (const result of bucket?.results ?? []) {
        const value = numeric(result?.amount?.value);
        if (value !== undefined) total += value;
        if (result?.amount?.currency) currency = currencyCode(result.amount.currency);
      }
    }
    if (!body?.has_more || !body?.next_page) break;
    url = `${base}&page=${encodeURIComponent(body.next_page)}`;
  }
  return [
    {
      provider: "openai",
      source: "openai-org-cost",
      kind: "cost",
      currency,
      spend: total,
      periodStart: new Date(now - 30 * DAY_MS).toISOString(),
      periodEnd: new Date(now).toISOString(),
      periodDays: 30,
    },
  ];
}

async function fetchAnthropic({ fetchImpl, timeoutMs, adminKey, now }) {
  const start = new Date(now - 30 * DAY_MS).toISOString();
  let url = `https://api.anthropic.com/v1/organizations/cost_report?starting_at=${encodeURIComponent(start)}&bucket_width=1d`;
  let total = 0;
  let currency = "USD";
  for (let page = 0; page < 5; page += 1) {
    const body = await requestJson(fetchImpl, url, {
      headers: { "x-api-key": adminKey, "anthropic-version": "2023-06-01" },
      timeoutMs,
    });
    const buckets = Array.isArray(body?.data) ? body.data : [];
    for (const bucket of buckets) {
      for (const result of bucket?.results ?? []) {
        const value = numeric(result?.amount) ?? numeric(result?.amount?.value);
        if (value !== undefined) total += value;
        if (result?.currency) currency = currencyCode(result.currency);
      }
    }
    if (!body?.has_more || !body?.next_page) break;
    url = `https://api.anthropic.com/v1/organizations/cost_report?starting_at=${encodeURIComponent(start)}&bucket_width=1d&page=${encodeURIComponent(body.next_page)}`;
  }
  return [
    {
      provider: "anthropic",
      source: "anthropic-cost-report",
      kind: "cost",
      currency,
      spend: total,
      periodStart: new Date(now - 30 * DAY_MS).toISOString(),
      periodEnd: new Date(now).toISOString(),
      periodDays: 30,
    },
  ];
}

/**
 * Resolves provider credentials and writes official billing snapshots.
 * Background refreshes are started by the plugin service; CLI --refresh creates
 * a one-shot manager.
 */
export class BillingManager {
  constructor({ api, cfg, logDir, logger, fetchImpl = globalThis.fetch, env = process.env, now = Date.now }) {
    this.api = api;
    this.cfg = cfg;
    this.logDir = logDir;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    this.env = env;
    this.now = now;
    this.writer = new BillingWriter({ dir: logDir, logger });
    this.timer = null;
    this.interval = null;
    this.inFlight = null;
    this.started = false;
    this.lastResults = [];
  }

  configuredProviders() {
    const configured = new Set(Object.keys(this.api?.config?.models?.providers ?? {}));
    const include = Array.isArray(this.cfg?.billing?.include) ? this.cfg.billing.include : [];
    for (const provider of include) configured.add(String(provider).trim().toLowerCase());
    for (const provider of Object.keys(ADMIN_KEYS)) {
      if (this.adminKey(provider)) configured.add(provider);
    }
    return configured;
  }

  adminKey(provider) {
    const configVars = this.api?.config?.env?.vars ?? {};
    for (const name of ADMIN_KEYS[provider] ?? []) {
      const value = this.env?.[name] ?? configVars[name];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return undefined;
  }

  async inferenceKey(provider) {
    try {
      const auth = await this.api?.runtime?.modelAuth?.resolveApiKeyForProvider?.({
        provider,
        cfg: this.api?.config,
      });
      if (auth?.apiKey) return auth.apiKey;
    } catch {
      // Fall through to explicit config/env keys.
    }
    const direct = this.api?.config?.models?.providers?.[provider]?.apiKey;
    if (typeof direct === "string" && direct.trim()) return direct.trim();
    const configVars = this.api?.config?.env?.vars ?? {};
    for (const name of PROVIDER_ENV_KEYS[provider] ?? []) {
      const value = this.env?.[name] ?? configVars[name];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return undefined;
  }

  baseUrl(provider) {
    const configured = this.api?.config?.models?.providers?.[provider]?.baseUrl;
    return trimBase(configured, DEFAULT_BASE_URLS[provider] ?? "");
  }

  async refresh({ providers } = {}) {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.refreshInternal({ providers }).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  async refreshInternal({ providers } = {}) {
    const requested = Array.isArray(providers) && providers.length > 0
      ? new Set(providers.map((provider) => String(provider).trim().toLowerCase()))
      : this.configuredProviders();
    const results = [];
    const now = this.now();

    for (const provider of requested) {
      const adapter = ADAPTERS[provider];
      if (!adapter) {
        results.push({ provider, status: "unsupported" });
        continue;
      }
      const adminBilling = provider === "openai" || provider === "anthropic";
      const apiKey = adminBilling ? this.adminKey(provider) : await this.inferenceKey(provider);
      if (!apiKey) {
        results.push({ provider, status: "missing-key", source: adapter.source, kind: adapter.kind });
        continue;
      }
      try {
        const snapshots = await adapter.fetch({
          fetchImpl: this.fetchImpl,
          timeoutMs: this.cfg?.billing?.timeoutMs ?? 8000,
          baseUrl: this.baseUrl(provider),
          apiKey,
          adminKey: apiKey,
          now,
        });
        const records = snapshots.map((snapshot) => {
          const { kind: billingKind, ...rest } = snapshot;
          return {
            v: 1,
            kind: "billing",
            billingKind,
            ts: new Date(now).toISOString(),
            provider,
            source: adapter.source,
            status: "ok",
            ...rest,
          };
        }).filter((snapshot) => snapshot.balance !== undefined || snapshot.spend !== undefined || snapshot.credits !== undefined);
        for (const record of records) this.writer.append(record);
        results.push({ provider, status: records.length > 0 ? "ok" : "empty", source: adapter.source, snapshots: records });
      } catch (error) {
        const message = redact(error instanceof Error ? error.message : String(error));
        const record = {
          v: 1,
          kind: "billing",
          ts: new Date(now).toISOString(),
          provider,
          source: adapter.source,
          status: "error",
          error: message,
          currency: null,
        };
        this.writer.append(record);
        results.push({ provider, status: "error", source: adapter.source, error: message });
        this.logger?.debug?.(`[model-log] billing refresh failed for ${provider}: ${message}`);
      }
    }

    await this.writer.flush();
    this.writer.prune(this.cfg?.retentionDays).catch(() => undefined);
    this.lastResults = results;
    return results;
  }

  start() {
    if (this.started) return;
    this.started = true;
    if (!this.cfg?.billing?.enabled) return;
    const minutes = this.cfg.billing.refreshMinutes;
    if (minutes <= 0) return;
    const initial = setTimeout(() => {
      this.refresh().catch(() => undefined);
    }, 5_000);
    initial.unref?.();
    this.timer = initial;
    if (minutes > 0) {
      const interval = setInterval(() => {
        this.refresh().catch(() => undefined);
      }, minutes * 60_000);
      interval.unref?.();
      this.interval = interval;
    }
    this.writer.prune(this.cfg.retentionDays).catch(() => undefined);
  }

  stop() {
    this.started = false;
    if (this.timer) clearTimeout(this.timer);
    if (this.interval) clearInterval(this.interval);
    this.timer = null;
    this.interval = null;
  }

  async latest() {
    return readBillingLatest(this.logDir);
  }
}

export function createBillingManager(options) {
  return new BillingManager(options);
}
