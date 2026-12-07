import fs from "node:fs";
import path from "node:path";

import { BillingManager } from "./billing.js";
import { formatBillingLine, formatBillingTable } from "./billing-format.js";
import { readBillingLatest } from "./billing-store.js";
import { collectDoctorReport, formatDoctorReport } from "./doctor.js";
import { resolveDisplay } from "./display.js";
import { formatCalls, formatSessionReport, formatSessions, formatSummary, formatTail } from "./format.js";
import { normalizeLanguage } from "./i18n.js";
import { CURRENCY_CODES, normalizeCurrency, resolveRate } from "./money.js";
import { PROVENANCE_JSON, provenanceLegend } from "./provenance.js";
import { canPrompt, formatSessionCandidates, selectSession } from "./prompt.js";

import { updatePluginConfig } from "./settings.js";
import { readRecords } from "./store.js";
import {
  describeSince,
  latestCalls,
  latestTurns,
  parseSince,
  sessionReport,
  summarize,
  summarizeSessions,
} from "./stats.js";

const BY_VALUES = ["model", "provider", "agent", "session", "day"];

function assertBy(value, t) {
  const by = String(value ?? "model").trim().toLowerCase();
  if (!BY_VALUES.includes(by)) {
    throw new Error(t("error.invalidBy", { value }));
  }
  return by;
}

function parseCount(value, fallback, flag, t) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(t("error.invalidCount", { flag, value }));
  return n;
}

function load(dir, sinceMs) {
  return readRecords(dir, { sinceMs });
}

function print(text) {
  process.stdout.write(`${text}\n`);
}

function displayMeta(display) {
  return {
    language: display.language,
    currency: display.currency,
    rate: display.money.rate,
    costUnit: "USD",
  };
}

function summaryToJson(dir, sinceMs, by, display, billing = []) {
  const { records, files, invalid, bytes } = load(dir, sinceMs);
  const result = summarize(records, { by, sinceMs });
  return {
    generatedAt: new Date().toISOString(),
    logDir: dir,
    since: sinceMs > 0 ? new Date(sinceMs).toISOString() : null,
    until: new Date(result.untilMs).toISOString(),
    by,
    display: displayMeta(display),
    provenance: PROVENANCE_JSON,
    rows: result.rows,
    totals: result.totals,
    counts: result.counts,
    context: result.context,
    billing,
    files,
    fileBytes: bytes,
    invalidLines: invalid,
  };
}

export function runSummary({ logDir, cfg }, opts = {}) {
  const display = resolveDisplay(opts, cfg);
  const { t } = display;
  const sinceMs = parseSince(opts.since, Date.now(), t);
  const by = assertBy(opts.by, t);
  const billing = readBillingLatest(logDir);
  if (opts.json) {
    print(JSON.stringify(summaryToJson(logDir, sinceMs, by, display, billing), null, 2));
    return;
  }
  const { records } = load(logDir, sinceMs);
  const result = summarize(records, { by, sinceMs });
  print(
    formatSummary(result, {
      logDir,
      sinceLabel: describeSince(sinceMs, t),
      billingLine: formatBillingLine(billing, t),
      t,
      money: display.money,
    }),
  );
}

export function runDoctor({ logDir, cfg, config }, opts = {}) {
  const display = resolveDisplay(opts, cfg);
  const { t } = display;
  const sinceMs = parseSince(opts.since, Date.now(), t);
  const report = collectDoctorReport({ logDir, pluginConfig: cfg, config, sinceMs });
  const billing = readBillingLatest(logDir);
  if (opts.json) {
    print(
      JSON.stringify(
        { ...report, billing, display: displayMeta(display), provenance: PROVENANCE_JSON },
        null,
        2,
      ),
    );
    return;
  }
  print(
    formatDoctorReport(report, {
      sinceLabel: describeSince(sinceMs, t),
      billingLine: formatBillingLine(billing, t),
      t,
      money: display.money,
    }),
  );
}

export function runSessions({ logDir, cfg }, opts = {}) {
  const display = resolveDisplay(opts, cfg);
  const { t } = display;
  const sinceMs = parseSince(opts.since, Date.now(), t);
  const { records } = load(logDir, sinceMs);
  const result = summarizeSessions(records, { sinceMs });
  if (opts.json) {
    print(
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          logDir,
          since: sinceMs > 0 ? new Date(sinceMs).toISOString() : null,
          until: new Date(result.untilMs).toISOString(),
          display: displayMeta(display),
          provenance: PROVENANCE_JSON,
          rows: result.rows,
          totals: result.totals,
          context: result.context,
          billing: readBillingLatest(logDir),
        },
        null,
        2,
      ),
    );
    return;
  }
  print(formatSessions(result, { logDir, sinceLabel: describeSince(sinceMs, t), t, money: display.money }));
}

export async function runSession({ logDir, cfg, api }, key, opts = {}) {
  const display = resolveDisplay(opts, cfg);
  const { t } = display;
  const sinceMs = parseSince(opts.since, Date.now(), t);
  const limit = parseCount(opts.limit, 10, "--limit", t);

  let target = key ? String(key).trim() : "";
  if (!target) {
    const { records } = load(logDir, sinceMs);
    const sessions = summarizeSessions(records, { sinceMs });
    if (sessions.rows.length === 0) {
      print(t("prompt.noSessions"));
      return;
    }
    if (opts.json) {
      print(
        JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            logDir,
            since: sinceMs > 0 ? new Date(sinceMs).toISOString() : null,
            display: displayMeta(display),
            provenance: PROVENANCE_JSON,
            billing: readBillingLatest(logDir),
            candidates: sessions.rows,
          },
          null,
          2,
        ),
      );
      return;
    }
    if (opts.interactive === false || !canPrompt()) {
      print(formatSessionCandidates(sessions.rows, { t, money: display.money }));
      return;
    }
    const selected = await selectSession(sessions.rows, { t, money: display.money });
    if (!selected) {
      print(t("prompt.canceled"));
      return;
    }
    target = selected.key;
  }

  const { records } = load(logDir, sinceMs);
  const report = sessionReport(records, target, { sinceMs, limit });
  if (!report) {
    throw new Error(t("error.sessionNotFound", { key: target }));
  }
  if (opts.json) {
    const payload = {
      generatedAt: new Date().toISOString(),
      logDir,
      since: sinceMs > 0 ? new Date(sinceMs).toISOString() : null,
      display: displayMeta(display),
      provenance: PROVENANCE_JSON,
      billing: readBillingLatest(logDir),
      ...report,
    };
    if (opts.contextOnly) delete payload.recentTurns;
    print(JSON.stringify(payload, null, 2));
    return;
  }
  print(
    formatSessionReport(report, {
      maxTurns: limit,
      includeTurns: opts.contextOnly !== true,
      t,
      money: display.money,
    }),
  );
}

export async function runBilling({ logDir, cfg, api, logger }, opts = {}) {
  const display = resolveDisplay(opts, cfg);
  const { t } = display;
  let results = [];
  if (opts.refresh) {
    const manager = new BillingManager({ api, cfg, logDir, logger });
    results = await manager.refresh({
      providers: opts.provider ? [opts.provider] : undefined,
    });
    manager.stop();
  }

  const snapshots = readBillingLatest(logDir).filter(
    (snapshot) => !opts.provider || snapshot.provider === opts.provider,
  );
  const pseudo = results
    .filter((result) => result.status === "missing-key" || result.status === "unsupported")
    .map((result) => ({
      provider: result.provider,
      source: result.source,
      status: result.status,
      billingKind: result.kind ?? "balance",
      currency: null,
      ts: new Date().toISOString(),
    }));
  const rows = [...snapshots, ...pseudo];

  if (opts.json) {
    print(
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          logDir,
          display: displayMeta(display),
          provenance: PROVENANCE_JSON,
          billing: snapshots,
          results,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (rows.length === 0) {
    print(t("billing.none"));
    print(t("billing.refreshHint"));
    return;
  }
  print(t("billing.title"));
  print(formatBillingTable(rows, t));
  print(provenanceLegend(t));
}

export function runRecent({ logDir, cfg }, kind, opts = {}) {
  const display = resolveDisplay(opts, cfg);
  const { t } = display;
  const sinceMs = parseSince(opts.since, Date.now(), t);
  const limit = parseCount(opts.limit, 10, "--limit", t);
  const selected = String(kind ?? "turns").trim().toLowerCase();
  if (!["turns", "calls"].includes(selected)) {
    throw new Error(t("recent.invalidKind", { value: kind }));
  }
  const { records } = load(logDir, sinceMs);
  if (opts.json) {
    const recordsOut = selected === "calls" ? latestCalls(records, limit) : latestTurns(records, limit);
    print(JSON.stringify({ kind: selected, records: recordsOut, provenance: PROVENANCE_JSON }, null, 2));
    return;
  }
  print(
    selected === "calls"
      ? formatCalls(latestCalls(records, limit), { t })
      : formatTail(latestTurns(records, limit), { t, money: display.money }),
  );
}

function csvEscape(value) {
  if (value === undefined || value === null) return "";
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function contextToken(record, id) {
  const components = record.contextBreakdown?.components;
  if (!Array.isArray(components)) return undefined;
  return components.find((entry) => entry.id === id)?.tokens;
}

function csvColumns(money) {
  return [
    ["kind", (r) => r.kind],
    ["ts", (r) => r.ts],
    ["runId", (r) => r.runId],
    ["callId", (r) => r.callId],
    ["sessionId", (r) => r.sessionId],
    ["sessionKey", (r) => r.sessionKey],
    ["agentId", (r) => r.agentId],
    ["provider", (r) => r.provider],
    ["model", (r) => r.model],
    ["resolvedRef", (r) => r.resolvedRef],
    ["input", (r) => r.usage?.input],
    ["output", (r) => r.usage?.output],
    ["cacheRead", (r) => r.usage?.cacheRead],
    ["cacheWrite", (r) => r.usage?.cacheWrite],
    ["totalTokens", (r) => r.usage?.total],
    ["cacheHitRate", (r) => r.cacheHitRate],
    ["costTotal", (r) => r.cost?.total],
    ["costStatus", (r) => r.cost?.status],
    ["costSource", (r) => r.cost?.source],
    ["usageSource", (r) => r.provenance?.usage],
    ["timingSource", (r) => r.provenance?.timing],
    ["contextSource", (r) => r.provenance?.context],
    ["costDisplayCurrency", () => money.code],
    ["costDisplayRate", () => money.rate],
    ["costDisplayTotal", (r) => money.convert(r.cost?.total)],
    ["elapsedMs", (r) => r.elapsedMs],
    ["ctxSystem", (r) => contextToken(r, "system")],
    ["ctxTools", (r) => contextToken(r, "tools")],
    ["ctxHistoryUser", (r) => contextToken(r, "history.user")],
    ["ctxHistoryAssistant", (r) => contextToken(r, "history.assistant")],
    ["ctxToolCalls", (r) => contextToken(r, "history.toolCalls")],
    ["ctxToolResults", (r) => contextToken(r, "history.toolResults")],
    ["ctxRuntime", (r) => contextToken(r, "history.runtime")],
    ["ctxHistoryOther", (r) => contextToken(r, "history.other")],
    ["ctxPrompt", (r) => contextToken(r, "prompt")],
    ["ctxImages", (r) => r.contextBreakdown?.images],
    ["ctxPromptTokens", (r) => r.contextBreakdown?.actualPromptTokens],
    ["ctxAttribution", (r) => r.contextBreakdown?.attribution],
    ["durationMs", (r) => r.durationMs],
    ["outcome", (r) => r.outcome],
    ["errorCategory", (r) => r.errorCategory],
  ];
}

export function runExport({ logDir, cfg }, opts = {}) {
  const display = resolveDisplay(opts, cfg);
  const { t } = display;
  const sinceMs = parseSince(opts.since, Date.now(), t);
  const kind = String(opts.kind ?? "all").trim().toLowerCase();
  if (!["all", "turn", "call"].includes(kind)) {
    throw new Error(t("export.invalidKind", { value: opts.kind }));
  }
  const format = String(opts.format ?? "jsonl").trim().toLowerCase();
  if (!["jsonl", "csv"].includes(format)) {
    throw new Error(t("export.invalidFormat", { value: opts.format }));
  }

  const { records } = load(logDir, sinceMs);
  const selected = kind === "all" ? records : records.filter((record) => record.kind === kind);
  let output;
  if (format === "jsonl") {
    output = selected.map((record) => JSON.stringify(record)).join("\n");
  } else {
    const columns = csvColumns(display.money);
    const header = columns.map(([name]) => name).join(",");
    const lines = selected.map((record) => columns.map(([, get]) => csvEscape(get(record))).join(","));
    output = [header, ...lines].join("\n");
  }
  if (output) output += "\n";

  if (opts.out) {
    const target = path.resolve(String(opts.out));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, output, { mode: 0o600 });
    print(t("export.wrote", { count: selected.length, target }));
    return;
  }
  process.stdout.write(output);
}

export async function runConfig({ logDir, cfg, api }, opts = {}) {
  const display = resolveDisplay(opts, cfg);
  const { t } = display;
  const settingLanguage = opts.lang !== undefined;
  const settingCurrency = opts.currency !== undefined;
  const settingRate = opts.rate !== undefined;
  const language = normalizeLanguage(opts.lang) ?? cfg.language ?? "en";
  const currency = normalizeCurrency(opts.currency) ?? cfg.currency ?? "USD";
  const rate = settingRate ? Number(opts.rate) : resolveRate(currency, cfg.currencyRates) ?? 1;

  const snapshot = {
    language,
    currency,
    rate,
    logDir,
    retentionDays: cfg.retentionDays,
    billing: { enabled: cfg.billing.enabled, refreshMinutes: cfg.billing.refreshMinutes },
  };

  if (!settingLanguage && !settingCurrency && !settingRate) {
    if (opts.json) {
      print(JSON.stringify(snapshot, null, 2));
      return;
    }
    print(t("config.title"));
    print(t("language.current", { lang: language }));
    print(t("currency.current", { code: currency, symbol: display.money.symbol, rate }));
    print(t("logDir", { dir: logDir }));
    print(t("config.retention", { days: cfg.retentionDays }));
    print(
      t("config.billing", {
        state: cfg.billing.enabled ? "on" : "off",
        minutes: cfg.billing.refreshMinutes,
      }),
    );
    return;
  }

  await updatePluginConfig(api, (draft) => {
    if (settingLanguage) draft.language = language;
    if (settingCurrency) draft.currency = currency;
    if (settingRate) {
      draft.currencyRates = { ...(draft.currencyRates ?? {}), [currency]: rate };
    }
  }, t);

  if (opts.json) {
    print(JSON.stringify(snapshot, null, 2));
    return;
  }
  if (settingLanguage) print(t("language.set", { lang: language }));
  if (settingCurrency || settingRate) print(t("currency.set", { code: currency, rate }));
  print(t("config.updated"));
}

function addDisplayOptions(command) {
  return command
    .option("--lang <code>", "Output language: en, zh-CN, zh-TW")
    .option("--currency <code>", `Display currency: ${CURRENCY_CODES.join(", ")}`)
    .option("--rate <number>", "Units per 1 USD for this invocation");
}

function withAction(command, handler) {
  return command.action(async function (...args) {
    const options = this.opts();
    await handler(this, options, ...args);
  });
}

/**
 * Register the `openclaw model-log` command tree. Commander is supplied by the
 * host, so this plugin has no runtime dependencies.
 */
export function registerModelLogCli(program, deps) {
  const { cfg, logDir, logger, config, api } = deps;

  const addSummaryOptions = (command) =>
    addDisplayOptions(command)
      .option("--since <range>", "Range: 24h, 7d, today, all, or YYYY-MM-DD", "24h")
      .option("--by <dimension>", `Group by: ${BY_VALUES.join("|")}`, "model")
      .option("--json", "Print machine-readable JSON", false);

  const root = program
    .command("model-log")
    .description("Inspect recorded model usage, prompt cache, latency, errors, cost, and official billing");

  withAction(addSummaryOptions(root), (_command, opts) => {
    runSummary({ logDir, cfg }, opts);
  });

  withAction(
    addDisplayOptions(root.command("sessions [session]").description("List sessions, or show one session; --context shows context composition only"))
      .option("--since <range>", "Range: 24h, 7d, today, all, or YYYY-MM-DD", "7d")
      .option("-n, --limit <count>", "Recent turns to show for one session", "10")
      .option("--context", "Show only context composition for one session", false)
      .option("--select", "Pick a session interactively when no key is given", false)
      .option("--json", "Print machine-readable JSON", false),
    (command, opts) => {
      const key = command.args[0];
      if (!key) {
        if (opts.select) {
          return runSession({ logDir, cfg, api }, undefined, { ...opts, contextOnly: opts.context });
        }
        return runSessions({ logDir, cfg }, opts);
      }
      return runSession({ logDir, cfg, api }, key, { ...opts, contextOnly: opts.context });
    },
  );

  withAction(
    addDisplayOptions(root.command("recent [kind]").description("Show recent turns, or provider calls with calls / --calls"))
      .option("--since <range>", "Range: 24h, 7d, today, all, or YYYY-MM-DD", "7d")
      .option("-n, --limit <count>", "Number of records to show", "10")
      .option("--calls", "Show provider calls instead of turns", false)
      .option("--json", "Print machine-readable JSON", false),
    (command, opts) => {
      const kind = opts.calls ? "calls" : command.args[0] ?? "turns";
      return runRecent({ logDir, cfg }, kind, opts);
    },
  );

  const billingCommand = addDisplayOptions(
    root.command("billing").description("Official provider billing and balance snapshots"),
  )
    .option("--provider <id>", "Filter cached snapshots by provider")
    .option("--json", "Print machine-readable JSON", false);
  withAction(billingCommand, (_command, opts) => runBilling({ logDir, cfg, api, logger }, opts));

  withAction(
    addDisplayOptions(
      billingCommand.command("sync").description("Fetch official billing data now"),
    )
      .option("--provider <id>", "Refresh one provider")
      .option("--json", "Print machine-readable JSON", false),
    (_command, opts) => runBilling({ logDir, cfg, api, logger }, { ...opts, refresh: true }),
  );

  withAction(
    addDisplayOptions(root.command("export").description("Export records as JSONL or CSV"))
      .option("--since <range>", "Range: 24h, 7d, today, all, or YYYY-MM-DD", "all")
      .option("--format <format>", "Output format: jsonl or csv", "jsonl")
      .option("--kind <kind>", "Record kind: all, turn, or call", "all")
      .option("--out <file>", "Write to a file instead of stdout"),
    (_command, opts) => {
      runExport({ logDir, cfg }, opts);
    },
  );

  withAction(
    addDisplayOptions(root.command("config").description("Show or set language, currency, and display rate"))
      .option("--json", "Print machine-readable JSON", false),
    (_command, opts) => runConfig({ logDir, cfg, api }, opts),
  );

  withAction(
    addDisplayOptions(root.command("doctor").description("Check hook access, log directory, recent records, context and billing coverage"))
      .option("--since <range>", "Coverage window: 24h, 7d, today, all, or YYYY-MM-DD", "7d")
      .option("--json", "Print machine-readable JSON", false),
    (_command, opts) => {
      runDoctor({ logDir, cfg, config }, opts);
    },
  );
}

/** Descriptor metadata used for lazy root CLI registration. */
export const CLI_DESCRIPTOR = {
  name: "model-log",
  description: "Inspect recorded model usage, cache, latency, and cost",
  hasSubcommands: true,
  machineOutput: ({ argv }) => argv.includes("--json") || argv.includes("export"),
};
