import fs from "node:fs";
import path from "node:path";

import { formatLocalTime, humanPercent } from "./format.js";
import { createTranslator } from "./i18n.js";
import { createMoneyFormatter } from "./money.js";
import { provenanceLegend } from "./provenance.js";
import { listLogFiles, readRecords } from "./store.js";
import { PLUGIN_ID, PLUGIN_VERSION } from "./util.js";

function nearestExistingParent(target) {
  let probe = target;
  for (let depth = 0; depth < 20; depth += 1) {
    if (fs.existsSync(probe)) return probe;
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  return null;
}

function checkWritable(dir) {
  try {
    const probe = nearestExistingParent(dir);
    if (!probe) return { ok: false, detail: "no existing parent directory" };
    fs.accessSync(probe, fs.constants.W_OK);
    if (fs.existsSync(dir)) {
      fs.accessSync(dir, fs.constants.W_OK);
    }
    return { ok: true, detail: dir };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Self-check for operators and plugin developers: install state, hook access,
 * log-directory health, recent record flow, context coverage, and pricing
 * coverage. Read-only.
 */
export function collectDoctorReport({
  logDir,
  pluginConfig = {},
  config = {},
  sinceMs = Date.now() - 7 * 86_400_000,
}) {
  const entry = config?.plugins?.entries?.[PLUGIN_ID] ?? {};
  const pluginGloballyEnabled = config?.plugins?.enabled !== false;
  const pluginEnabled = pluginGloballyEnabled && entry?.enabled !== false;
  const access = entry?.hooks?.allowConversationAccess === true;
  const writable = checkWritable(logDir);
  const files = listLogFiles(logDir);
  const { records, invalid, bytes } = readRecords(logDir, { sinceMs });

  const turns = records.filter((record) => record.kind === "turn");
  const calls = records.filter((record) => record.kind === "call");
  const recentTurns = turns.slice(-20);
  const recentWithContext = recentTurns.filter((turn) => turn.contextBreakdown).length;
  const contextTurns = turns.filter((turn) => turn.contextBreakdown).length;
  const unpriced = turns.filter((turn) => !Number.isFinite(turn.cost?.total));
  const errors = calls.filter((call) => call.outcome && call.outcome !== "completed").length;

  let input = 0;
  let cacheRead = 0;
  let cost = 0;
  for (const turn of turns) {
    input += turn.usage?.input ?? 0;
    cacheRead += turn.usage?.cacheRead ?? 0;
    if (Number.isFinite(turn.cost?.total)) cost += turn.cost.total;
  }
  const cacheHitRate = input + cacheRead > 0 ? cacheRead / (input + cacheRead) : null;
  const lastTs = records.length > 0 ? records[records.length - 1].ts : null;

  const checks = [
    { id: "plugin.enabled", ok: pluginEnabled, detail: pluginEnabled ? "enabled in config" : "disabled in config" },
    {
      id: "plugin.conversationAccess",
      ok: access,
      detail: access
        ? "llm_input/llm_output hooks are allowed"
        : "plugins.entries.model-log.hooks.allowConversationAccess is not true",
    },
    {
      id: "plugin.trackCalls",
      ok: pluginConfig.trackCalls !== false,
      detail: pluginConfig.trackCalls === false ? "model_call_ended recording is off" : "call records are on",
    },
    { id: "log.dir", ok: fs.existsSync(logDir), detail: logDir },
    { id: "log.writable", ok: writable.ok, detail: writable.detail },
    {
      id: "records.recent",
      ok: records.length > 0,
      detail: records.length > 0 ? `${turns.length} turn(s), ${calls.length} call(s)` : "no records in range",
    },
  ];

  const warnings = [];
  if (!pluginGloballyEnabled) {
    warnings.push({
      level: "error",
      code: "plugins-disabled",
      vars: {},
      message: "plugins.enabled is false",
      fix: "openclaw config set plugins.enabled true",
    });
  }
  if (!access) {
    warnings.push({
      level: "error",
      code: "conversation-access",
      vars: {},
      message: "Conversation hooks are blocked, so no turns will be recorded.",
      fix: `openclaw config set plugins.entries.${PLUGIN_ID}.hooks.allowConversationAccess true`,
    });
  }
  if (!writable.ok) {
    warnings.push({
      level: "error",
      code: "log-dir-not-writable",
      vars: { detail: writable.detail },
      message: `Log directory is not writable: ${writable.detail}`,
      fix: "Set plugins.entries.model-log.config.logDir to a writable absolute path.",
    });
  }
  if (records.length === 0) {
    warnings.push({
      level: "warn",
      code: "no-records",
      vars: {},
      message: "No records in the selected range. Send a normal agent message, then run doctor again.",
      fix: "openclaw agent --agent main --session-key agent:main:model-log-dev -m \"ping\"",
    });
  } else if (recentTurns.length > 0 && recentWithContext === 0) {
    warnings.push({
      level: "warn",
      code: "no-context-breakdown",
      vars: {},
      message: "Recent turns have no context breakdown. Check that llm_input is enabled.",
      fix: "Confirm conversation access and generate a new turn after `openclaw plugins reload model-log`.",
    });
  }
  if (unpriced.length > 0) {
    warnings.push({
      level: "warn",
      code: "unpriced-turns",
      vars: { count: unpriced.length },
      message: `${unpriced.length} turn(s) have no price in the selected range.`,
      fix: "Add plugins.entries.model-log.config.pricing or models.providers.<provider>.models[].cost.",
    });
  }
  if (invalid > 0) {
    warnings.push({
      level: "warn",
      code: "invalid-lines",
      vars: { count: invalid },
      message: `${invalid} malformed JSONL line(s) were skipped while reading.`,
      fix: "Check the log file for a torn write or disk issue.",
    });
  }

  return {
    ok: warnings.every((warning) => warning.level !== "error"),
    generatedAt: new Date().toISOString(),
    pluginVersion: PLUGIN_VERSION,
    logDir,
    checks,
    warnings,
    stats: {
      files: files.length,
      bytes,
      records: records.length,
      turns: turns.length,
      calls: calls.length,
      errors,
      contextTurns,
      recentTurns: recentTurns.length,
      recentWithContext,
      unpricedTurns: unpriced.length,
      cost,
      cacheHitRate,
      lastTs,
    },
  };
}

export function formatDoctorReport(report, options = {}) {
  const t = options.t ?? createTranslator("en");
  const money = options.money ?? createMoneyFormatter({ currency: "USD", rates: { USD: 1 } });
  const { sinceLabel, billingLine } = options;
  const stats = report.stats;
  const lines = [];
  lines.push(`${t("doctor.title")} · ${report.pluginVersion}${sinceLabel ? ` · ${sinceLabel}` : ""}`);
  lines.push(t("logDir", { dir: report.logDir }));
  lines.push("");
  lines.push(t("doctor.checks"));

  const checkDetail = (check) => {
    switch (check.id) {
      case "plugin.enabled":
        return check.ok ? t("doctor.check.enabled") : t("doctor.check.disabled");
      case "plugin.conversationAccess":
        return check.ok ? t("doctor.check.accessOk") : t("doctor.check.accessBlocked");
      case "plugin.trackCalls":
        return check.ok ? t("doctor.check.callsOn") : t("doctor.check.callsOff");
      case "records.recent":
        return check.ok
          ? t("doctor.check.records", { turns: stats.turns, calls: stats.calls })
          : t("doctor.check.noRecords");
      default:
        return check.detail;
    }
  };

  for (const check of report.checks) {
    lines.push(`${check.ok ? "✓" : "✗"} ${check.id.padEnd(28)} ${checkDetail(check)}`);
  }

  lines.push("");
  lines.push(
    t("doctor.stats", {
      turns: stats.turns,
      calls: stats.calls,
      errors: stats.errors,
      unpriced: stats.unpricedTurns,
      hit: humanPercent(stats.cacheHitRate),
      cost: money.format(stats.cost),
    }),
  );
  lines.push(
    t("doctor.coverage", {
      context: stats.contextTurns,
      turns: stats.turns,
      last: stats.lastTs ? formatLocalTime(stats.lastTs) : "—",
      files: stats.files,
      kb: (stats.bytes / 1024).toFixed(1),
    }),
  );

  if (report.warnings.length > 0) {
    lines.push("");
    lines.push(t("doctor.warnings"));
    const warningKeys = {
      "plugins-disabled": "doctor.warn.pluginsDisabled",
      "conversation-access": "doctor.warn.conversationAccess",
      "log-dir-not-writable": "doctor.warn.logDir",
      "no-records": "doctor.warn.noRecords",
      "no-context-breakdown": "doctor.warn.noContext",
      "unpriced-turns": "doctor.warn.unpriced",
      "invalid-lines": "doctor.warn.invalid",
    };
    for (const warning of report.warnings) {
      const key = warningKeys[warning.code];
      const message = key ? t(key, warning.vars ?? {}) : warning.message;
      lines.push(`${warning.level === "error" ? "✗" : "!"} ${warning.code}: ${message}`);
      if (warning.fix) lines.push(`  ${t("doctor.fixPrefix")}: ${warning.fix}`);
    }
  } else {
    lines.push("");
    lines.push(t("doctor.noWarnings"));
  }
  if (billingLine) {
    lines.push("");
    lines.push(billingLine);
  }
  lines.push("");
  lines.push(provenanceLegend(t));
  return lines.join("\n");
}
