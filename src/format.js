import { createTranslator } from "./i18n.js";
import { mark, provenanceLegend } from "./provenance.js";
import { createMoneyFormatter, formatUsd as formatUsdValue } from "./money.js";
import { localStamp } from "./util.js";
import { displayWidth, padEndDisplay, padStartDisplay, truncateDisplay } from "./width.js";

const DEFAULT_T = createTranslator("en");
const DEFAULT_MONEY = createMoneyFormatter({ currency: "USD", rates: { USD: 1 } });

function resolveOptions(options = {}) {
  return {
    t: options.t ?? DEFAULT_T,
    money: options.money ?? DEFAULT_MONEY,
  };
}

export function humanTokens(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}b`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

/** Backwards-compatible USD formatter. */
export function humanUsd(value) {
  return formatUsdValue(value);
}

export function humanPercent(rate) {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "—";
  return `${(rate * 100).toFixed(1)}%`;
}

export function humanDuration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

export function humanBytes(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "—";
  if (value >= 1_048_576) return `${(value / 1_048_576).toFixed(1)}MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)}KB`;
  return `${value}B`;
}

export function formatLocalTime(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "unknown";
  const datePart = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return `${datePart} ${localStamp(d)}`;
}

/** Simple table that accounts for CJK display width. */
export function renderTable(headers, rows, align = []) {
  const widths = headers.map((header, index) => {
    let width = displayWidth(header);
    for (const row of rows) {
      width = Math.max(width, displayWidth(row[index] ?? ""));
    }
    return width;
  });

  const formatRow = (row) =>
    row
      .map((cell, index) => {
        const text = String(cell ?? "");
        return align[index] === "right" ? padStartDisplay(text, widths[index]) : padEndDisplay(text, widths[index]);
      })
      .join("  ")
      .replace(/\s+$/u, "");

  const lines = [formatRow(headers)];
  lines.push(widths.map((width) => "─".repeat(width)).join("  "));
  for (const row of rows) lines.push(formatRow(row));
  return lines.join("\n");
}

function truncateKey(key, max = 64) {
  return truncateDisplay(String(key ?? ""), max);
}

function byHeader(by, t) {
  switch (by) {
    case "provider":
      return t("table.provider");
    case "agent":
      return t("table.agent");
    case "session":
      return t("table.session");
    case "day":
      return t("table.day");
    case "model":
    default:
      return t("table.model");
  }
}

function contextTokens(context, ids) {
  if (!context || !Array.isArray(context.components)) return 0;
  return context.components
    .filter((entry) => ids.includes(entry.id))
    .reduce((total, entry) => total + (Number.isFinite(entry.tokens) ? entry.tokens : 0), 0);
}

const HISTORY_IDS = [
  "history.user",
  "history.assistant",
  "history.toolCalls",
  "history.toolResults",
  "history.runtime",
  "history.other",
];

function formatContextLine(context, t) {
  if (!context || !context.turnsWithContext) return null;
  const system = contextTokens(context, ["system"]);
  const tools = contextTokens(context, ["tools"]);
  const history = contextTokens(context, HISTORY_IDS);
  const prompt = contextTokens(context, ["prompt"]);
  const total = system + tools + history + prompt;
  if (total <= 0) return null;
  const pct = (value) => `${((value / total) * 100).toFixed(0)}%`;
  return `${t("contextSent", {
    system: pct(system),
    tools: pct(tools),
    history: pct(history),
    prompt: pct(prompt),
    turns: context.turnsWithContext,
  })} [C]`;
}

function componentName(entry, t) {
  const key = `component.${entry.id}`;
  const translated = t(key);
  return translated === key ? entry.label ?? entry.id : translated;
}

export function formatSummary(result, options = {}) {
  const { t, money } = resolveOptions(options);
  const { logDir, sinceLabel, maxRows, billingLine } = options;

  const headers = [
    mark(byHeader(result.by, t), "M"),
    mark(t("table.turns"), "M"),
    mark(t("table.input"), "P"),
    mark(t("table.output"), "P"),
    mark(t("table.cacheRead"), "P"),
    mark(t("table.cacheWrite"), "P"),
    mark(t("table.hit"), "D"),
    mark(t("table.cost"), "E"),
    mark(t("table.calls"), "M"),
    mark(t("table.err"), "M"),
    mark(t("table.p50"), "M"),
    mark(t("table.p95"), "M"),
  ];
  const align = ["left", "right", "right", "right", "right", "right", "right", "right", "right", "right", "right", "right"];

  const visibleRows =
    Number.isInteger(maxRows) && maxRows > 0 ? result.rows.slice(0, maxRows) : result.rows;
  const hiddenRows = result.rows.length - visibleRows.length;

  const rows = visibleRows.map((row) => [
    truncateKey(row.key),
    String(row.turns),
    humanTokens(row.input),
    humanTokens(row.output),
    humanTokens(row.cacheRead),
    humanTokens(row.cacheWrite),
    humanPercent(row.cacheHitRate),
    money.format(row.cost),
    String(row.calls),
    String(row.errors),
    humanDuration(row.p50DurationMs),
    humanDuration(row.p95DurationMs),
  ]);

  const totals = result.totals;
  rows.push([
    t("total"),
    String(totals.turns),
    humanTokens(totals.input),
    humanTokens(totals.output),
    humanTokens(totals.cacheRead),
    humanTokens(totals.cacheWrite),
    humanPercent(totals.cacheHitRate),
    money.format(totals.cost),
    String(totals.calls),
    String(totals.errors),
    humanDuration(totals.p50DurationMs),
    humanDuration(totals.p95DurationMs),
  ]);

  const rangeLabel =
    result.sinceMs > 0
      ? t("range", { from: formatLocalTime(result.sinceMs), to: formatLocalTime(result.untilMs) })
      : t("rangeUpTo", { time: formatLocalTime(result.untilMs) });

  const lines = [];
  lines.push(`${t("brand")} · ${sinceLabel ?? t("selectedRange")} · ${rangeLabel}`);
  lines.push(
    t("summaryCounts", {
      turns: totals.turns,
      calls: totals.calls,
      errors: totals.errors,
      unpriced: totals.unpricedTurns,
    }),
  );
  if (logDir) lines.push(t("logDir", { dir: logDir }));
  const contextLine = formatContextLine(result.context, t);
  if (contextLine) lines.push(contextLine);
  lines.push("");

  if (result.rows.length === 0) {
    lines.push(t("noModelRecords"));
    lines.push(t("sendMessageHint"));
  } else {
    lines.push(renderTable(headers, rows, align));
    if (hiddenRows > 0) lines.push(t("moreGroups", { count: hiddenRows }));
    if (totals.unpricedTurns > 0) lines.push(t("unpricedTip", { count: totals.unpricedTurns }));
    lines.push("");
    lines.push(t("costNote", { currency: money.code }));
  }
  if (billingLine) {
    lines.push("");
    lines.push(billingLine);
  }
  lines.push(provenanceLegend(t));
  return lines.join("\n");
}

export function formatSessions(result, options = {}) {
  const { t, money } = resolveOptions(options);
  const { logDir, sinceLabel, maxRows } = options;

  const headers = [
    mark(t("table.session"), "M"),
    mark(t("table.turns"), "M"),
    mark(t("table.input"), "P"),
    mark(t("table.output"), "P"),
    mark(t("table.cacheRead"), "P"),
    mark(t("table.hit"), "D"),
    mark(t("table.cost"), "E"),
    mark(t("table.system"), "C"),
    mark(t("table.tools"), "C"),
    mark(t("table.history"), "C"),
    mark(t("table.prompt"), "C"),
  ];
  const align = ["left", "right", "right", "right", "right", "right", "right", "right", "right", "right", "right"];

  const visible = Number.isInteger(maxRows) && maxRows > 0 ? result.rows.slice(0, maxRows) : result.rows;
  const hidden = result.rows.length - visible.length;

  const contextCell = (context, ids) => {
    if (!context || !context.turnsWithContext) return "—";
    return humanTokens(contextTokens(context, ids));
  };

  const rows = visible.map((row) => [
    truncateKey(row.key, 48),
    String(row.turns),
    humanTokens(row.input),
    humanTokens(row.output),
    humanTokens(row.cacheRead),
    humanPercent(row.cacheHitRate),
    money.format(row.cost),
    contextCell(row.context, ["system"]),
    contextCell(row.context, ["tools"]),
    contextCell(row.context, HISTORY_IDS),
    contextCell(row.context, ["prompt"]),
  ]);

  const totals = result.totals;
  rows.push([
    t("total"),
    String(totals.turns),
    humanTokens(totals.input),
    humanTokens(totals.output),
    humanTokens(totals.cacheRead),
    humanPercent(totals.cacheHitRate),
    money.format(totals.cost),
    contextCell(totals.context, ["system"]),
    contextCell(totals.context, ["tools"]),
    contextCell(totals.context, HISTORY_IDS),
    contextCell(totals.context, ["prompt"]),
  ]);

  const rangeLabel =
    result.sinceMs > 0
      ? t("range", { from: formatLocalTime(result.sinceMs), to: formatLocalTime(result.untilMs) })
      : t("rangeUpTo", { time: formatLocalTime(result.untilMs) });

  const lines = [];
  lines.push(`${t("sessionsBrand")} · ${sinceLabel ?? t("selectedRange")} · ${rangeLabel}`);
  lines.push(
    t("sessionsCounts", {
      sessions: totals.sessions,
      turns: totals.turns,
      calls: totals.calls,
      errors: totals.errors,
      unpriced: totals.unpricedTurns,
    }),
  );
  if (logDir) lines.push(t("logDir", { dir: logDir }));
  const contextLine = formatContextLine(result.context, t);
  if (contextLine) lines.push(contextLine);
  lines.push("");

  if (result.rows.length === 0) {
    lines.push(t("noSessionRecords"));
  } else {
    lines.push(renderTable(headers, rows, align));
    if (hidden > 0) lines.push(t("moreSessions", { count: hidden }));
    lines.push("");
    lines.push(t("contextNote"));
    lines.push(provenanceLegend(t));
  }
  return lines.join("\n");
}

function formatComponentTable(context, t) {
  const components = (context?.components ?? []).filter(
    (entry) => entry.id !== "images" && (entry.chars > 0 || entry.tokens > 0),
  );
  if (components.length === 0) return t("session.noContext");
  const rows = components.map((entry) => [
    componentName(entry, t),
    humanTokens(entry.tokens),
    humanPercent(entry.share),
    humanTokens(entry.chars),
  ]);
  return renderTable(
    [
      t("table.component"),
      mark(t("table.tokens"), "C"),
      mark(t("table.share"), "C"),
      mark(t("table.chars"), "C"),
    ],
    rows,
    ["left", "right", "right", "right"],
  );
}

export function formatSessionReport(report, options = {}) {
  const { t, money } = resolveOptions(options);
  const { maxTurns, includeTurns = true } = options;
  const session = report?.session;
  if (!session) return t("session.notFound");

  const lines = [];
  lines.push(t("session.title", { key: session.key }));
  const models = (session.models ?? []).join(", ") || t("unknown");
  lines.push(
    t("session.meta", {
      agent: session.agentId ?? t("unknown"),
      models,
      turns: session.turns,
      calls: session.calls,
      errors: session.errors,
    }),
  );
  if (session.firstTs) {
    lines.push(t("session.range", { first: formatLocalTime(session.firstTs), last: formatLocalTime(session.lastTs) }));
  }
  lines.push("");
  lines.push(
    `${t("session.tokens", {
      input: humanTokens(session.input),
      output: humanTokens(session.output),
      cacheRead: humanTokens(session.cacheRead),
      cacheWrite: humanTokens(session.cacheWrite),
      prompt: humanTokens(session.input + session.cacheRead + session.cacheWrite),
    })} [P]`,
  );
  lines.push(
    `${t("session.cacheCost", {
      hit: humanPercent(session.cacheHitRate),
      cost: money.format(session.cost),
    })} [D/E]${session.unpricedTurns > 0 ? t("session.unpricedSuffix", { count: session.unpricedTurns }) : ""}`,
  );
  if (session.contextWindow?.budgetTokens && session.contextWindow?.usedTokens) {
    lines.push(
      `${t("session.contextWindow", {
        used: humanTokens(session.contextWindow.usedTokens),
        budget: humanTokens(session.contextWindow.budgetTokens),
        pct: humanPercent(session.contextWindow.usedPct),
      })} [P]`,
    );
  }
  lines.push("");
  lines.push(`${t("session.contextTitle", { turns: report.context?.turnsWithContext ?? 0 })} [C]`);
  lines.push(formatComponentTable(report.context, t));
  if (report.context?.images > 0) {
    lines.push(`${t("session.images", { count: report.context.images })} [C]`);
  }
  const contextLine = formatContextLine(report.context, t);
  if (contextLine) lines.push(contextLine);

  const turns = report.recentTurns ?? [];
  const limit = Number.isInteger(maxTurns) && maxTurns > 0 ? maxTurns : turns.length;
  if (includeTurns && turns.length > 0) {
    lines.push("");
    lines.push(t("session.recentTurns"));
    const rows = turns.slice(0, limit).map((turn) => [
      localStamp(new Date(turn.ts)),
      truncateDisplay(turn.resolvedRef || `${turn.provider ?? "?"}/${turn.model ?? "?"}`, 28),
      humanTokens(turn.usage?.input),
      humanTokens(turn.usage?.output),
      humanTokens(turn.usage?.cacheRead),
      humanPercent(turn.cacheHitRate),
      money.format(turn.cost?.total),
      humanTokens(turn.promptTokens),
    ]);
    lines.push(
      renderTable(
        [
          mark(t("table.time"), "M"),
          mark(t("table.model"), "M"),
          mark(t("table.input"), "P"),
          mark(t("table.output"), "P"),
          mark(t("table.cacheRead"), "P"),
          mark(t("table.hit"), "D"),
          mark(t("table.cost"), "E"),
          mark(t("table.prompt"), "P"),
        ],
        rows,
        ["left", "left", "right", "right", "right", "right", "right", "right"],
      ),
    );
  }
  lines.push("");
  lines.push(provenanceLegend(t));
  return lines.join("\n");
}

export function formatTail(records, options = {}) {
  const { t, money } = resolveOptions(options);
  if (records.length === 0) return t("tail.none");
  return records
    .map((record) => {
      const usage = record.usage ?? {};
      const model = record.resolvedRef || `${record.provider ?? "?"}/${record.model ?? "?"}`;
      const cost = record.cost?.total;
      const parts = [
        localStamp(new Date(record.ts)),
        padEndDisplay(model, 32),
        `${t("tail.in")} ${humanTokens(usage.input)} [P]`,
        `${t("tail.out")} ${humanTokens(usage.output)} [P]`,
        `${t("tail.cache")} ${humanTokens(usage.cacheRead)} [P] (${humanPercent(record.cacheHitRate)} [D])`,
        `${money.format(cost)} [E]`,
      ];
      if (record.elapsedMs) parts.push(`${t("tail.elapsed")} ${humanDuration(record.elapsedMs)} [M]`);
      return parts.join("  ");
    })
    .join("\n") + `\n\n${provenanceLegend(t)}`;
}

export function formatCalls(records, options = {}) {
  const { t } = resolveOptions(options);
  if (records.length === 0) return t("calls.none");
  return records
    .map((record) => {
      const when = localStamp(new Date(record.ts));
      const model = record.resolvedRef || `${record.provider ?? "?"}/${record.model ?? "?"}`;
      const outcome =
        record.outcome === "completed"
          ? t("calls.ok")
          : record.outcome
            ? `${t("calls.error")}${record.errorCategory ? `:${record.errorCategory}` : ""}`
            : t("calls.unknown");
      const parts = [
        when,
        padEndDisplay(model, 32),
        padEndDisplay(`${outcome} [M]`, 16),
        `${humanDuration(record.durationMs)} [M]`,
        `${t("calls.ttfb")} ${humanDuration(record.timeToFirstByteMs)} [M]`,
        `${humanBytes(record.requestPayloadBytes)}→${humanBytes(record.responseStreamBytes)} [M]`,
      ];
      if (record.failureKind) parts.push(record.failureKind);
      return parts.join("  ");
    })
    .join("\n") + `\n\n${provenanceLegend(t)}`;
}
