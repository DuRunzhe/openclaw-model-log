import { formatBillingLine, formatBillingTable } from "./billing-format.js";
import { readBillingLatest } from "./billing-store.js";
import { collectDoctorReport, formatDoctorReport } from "./doctor.js";
import { resolveDisplay } from "./display.js";
import { formatCalls, formatSessionReport, formatSessions, formatSummary, formatTail } from "./format.js";
import { provenanceLegend } from "./provenance.js";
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

function parseLimit(token, fallback) {
  const n = Number(token);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 50) : fallback;
}

/**
 * `/model-log` chat command. Mirrors the consolidated CLI:
 * summary / sessions / recent / billing / config / doctor.
 */
export function registerModelLogCommand(api, { logDir, cfg }) {
  const handler = async (ctx) => {
    try {
      const display = resolveDisplay({}, cfg);
      const { t, money } = display;
      const args = String(ctx?.args ?? "").trim();
      const tokens = args.length > 0 ? args.split(/\s+/) : [];
      const head = (tokens[0] ?? "").toLowerCase();

      if (head === "doctor") {
        const report = collectDoctorReport({
          logDir,
          pluginConfig: cfg,
          config: ctx?.config ?? api.config ?? {},
          sinceMs: Date.now() - 7 * 86_400_000,
        });
        const billing = readBillingLatest(logDir);
        return {
          text: formatDoctorReport(report, {
            sinceLabel: "7d",
            billingLine: formatBillingLine(billing, t),
            t,
            money,
          }),
        };
      }

      if (head === "billing") {
        const snapshots = readBillingLatest(logDir);
        if (snapshots.length === 0) {
          return { text: `${t("billing.none")}\n${t("billing.refreshHint")}` };
        }
        return {
          text: `${t("billing.title")}\n${formatBillingTable(snapshots, t)}\n\n${provenanceLegend(t)}`,
        };
      }

      if (head === "config") {
        return {
          text: [
            t("config.title"),
            t("language.current", { lang: display.language }),
            t("currency.current", { code: display.currency, symbol: money.symbol, rate: money.rate }),
            t("logDir", { dir: logDir }),
            t("config.retention", { days: cfg.retentionDays }),
            t("config.billing", {
              state: cfg.billing.enabled ? "on" : "off",
              minutes: cfg.billing.refreshMinutes,
            }),
          ].join("\n"),
        };
      }

      if (head === "sessions") {
        const sessionKey = tokens[1];
        if (!sessionKey) {
          const sinceMs = parseSince("7d", Date.now(), t);
          const { records } = readRecords(logDir, { sinceMs });
          const result = summarizeSessions(records, { sinceMs });
          return {
            text: formatSessions(result, { logDir, sinceLabel: "7d", maxRows: 8, t, money }),
          };
        }
        const sinceMs = parseSince("30d", Date.now(), t);
        const { records } = readRecords(logDir, { sinceMs });
        const report = sessionReport(records, sessionKey, { sinceMs, limit: 5 });
        if (!report) return { text: t("error.sessionNotFound", { key: sessionKey }) };
        const contextOnly = tokens.slice(2).some((token) => token.toLowerCase() === "context" || token === "--context");
        return {
          text: formatSessionReport(report, {
            maxTurns: 5,
            includeTurns: !contextOnly,
            t,
            money,
          }),
        };
      }

      if (head === "recent") {
        const kind = tokens[1]?.toLowerCase() === "calls" ? "calls" : "turns";
        const limit = parseLimit(tokens[2], 8);
        const sinceMs = parseSince("7d", Date.now(), t);
        const { records } = readRecords(logDir, { sinceMs });
        const text =
          kind === "calls"
            ? formatCalls(latestCalls(records, limit), { t })
            : formatTail(latestTurns(records, limit), { t, money });
        return { text: `${text}\n\n${t("logDir", { dir: logDir })}` };
      }

      const sinceToken = head && head !== "summary" ? head : "24h";
      // Chat handlers run on the Gateway event loop; never scan every file.
      const sinceMs = parseSince(sinceToken === "all" ? "30d" : sinceToken, Date.now(), t);
      const { records } = readRecords(logDir, { sinceMs });
      const result = summarize(records, { by: "model", sinceMs });
      const billing = readBillingLatest(logDir);
      return {
        text: formatSummary(result, {
          logDir,
          sinceLabel: describeSince(sinceMs, t),
          maxRows: 8,
          billingLine: formatBillingLine(billing, t),
          t,
          money,
        }),
      };
    } catch (error) {
      return { text: `Model log failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  };

  api.registerCommand({
    name: "model-log",
    description: "Show recorded model tokens, prompt cache, latency, cost, and official billing",
    acceptsArgs: true,
    handler,
  });
}
