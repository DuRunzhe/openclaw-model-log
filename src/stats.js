import { aggregateContext } from "./context.js";
import { createTranslator } from "./i18n.js";
import { startOfLocalDay, localDateKey } from "./util.js";

/**
 * Parse a `--since` range. Accepted forms:
 *   24h, 90m, 7d, 2w, today, all, 2026-11-01 (local calendar day)
 */
export function parseSince(value, now = Date.now(), t = createTranslator("en")) {
  const raw = String(value ?? "24h").trim().toLowerCase();
  if (!raw || raw === "24h") return now - 24 * 60 * 60 * 1000;
  if (raw === "all" || raw === "forever") return 0;
  if (raw === "today") return startOfLocalDay(now);

  const relative = /^(\d+(?:\.\d+)?)\s*(m|h|d|w)$/.exec(raw);
  if (relative) {
    const amount = Number(relative[1]);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error(t("error.invalidSince", { value }));
    const unitMs = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[relative[2]];
    return now - amount * unitMs;
  }

  const isoDay = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (isoDay) {
    const year = Number(isoDay[1]);
    const month = Number(isoDay[2]);
    const day = Number(isoDay[3]);
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
      throw new Error(t("error.invalidSince", { value }));
    }
    return date.getTime();
  }

  throw new Error(t("error.invalidSince", { value }));
}

export function describeSince(sinceMs, t = createTranslator("en")) {
  if (!Number.isFinite(sinceMs) || sinceMs <= 0) return t("allTime");
  const ms = Date.now() - sinceMs;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 90) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  const days = Math.round(hours / 24);
  return `${days}d`;
}

function recordTokens(record) {
  const usage = record.usage;
  if (!usage || typeof usage !== "object") return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const input = numberOrZero(usage.input);
  const output = numberOrZero(usage.output);
  const cacheRead = numberOrZero(usage.cacheRead);
  const cacheWrite = numberOrZero(usage.cacheWrite);
  const total = numberOrZero(usage.total) || input + output + cacheRead + cacheWrite;
  return { input, output, cacheRead, cacheWrite, total };
}

function numberOrZero(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function groupKeyFor(record, by) {
  switch (by) {
    case "provider":
      return record.provider || "unknown";
    case "agent":
      return record.agentId || "unknown";
    case "session":
      return record.sessionKey || record.sessionId || "unknown";
    case "day":
      return localDateKey(record.ts);
    case "model":
    default:
      return record.provider && record.model ? `${record.provider}/${record.model}` : record.model || "unknown";
  }
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

/**
 * Aggregate turn records (tokens, cache, cost) and call records (latency,
 * outcome) into one row per group.
 */
export function summarize(records, { by = "model", sinceMs = 0, now = Date.now() } = {}) {
  const rows = new Map();
  const latencies = new Map();
  let turns = 0;
  let calls = 0;
  let errors = 0;
  let unpricedTurns = 0;

  const rowFor = (key) => {
    let row = rows.get(key);
    if (!row) {
      row = {
        key,
        turns: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: 0,
        pricedTurns: 0,
        unpricedTurns: 0,
        calls: 0,
        errors: 0,
        durationSum: 0,
        ttfbSum: 0,
        ttfbCount: 0,
        requestBytes: 0,
        responseBytes: 0,
      };
      rows.set(key, row);
      latencies.set(key, []);
    }
    return row;
  };

  for (const record of records) {
    const key = groupKeyFor(record, by);
    const row = rowFor(key);
    if (record.kind === "turn") {
      turns += 1;
      row.turns += 1;
      const tokens = recordTokens(record);
      row.input += tokens.input;
      row.output += tokens.output;
      row.cacheRead += tokens.cacheRead;
      row.cacheWrite += tokens.cacheWrite;
      row.totalTokens += tokens.total;
      const cost = record.cost?.total;
      if (typeof cost === "number" && Number.isFinite(cost)) {
        row.cost += cost;
        row.pricedTurns += 1;
      } else {
        row.unpricedTurns += 1;
        unpricedTurns += 1;
      }
    } else if (record.kind === "call") {
      calls += 1;
      row.calls += 1;
      const duration = numberOrZero(record.durationMs);
      row.durationSum += duration;
      latencies.get(key)?.push(duration);
      const ttfb = record.timeToFirstByteMs;
      if (typeof ttfb === "number" && Number.isFinite(ttfb)) {
        row.ttfbSum += ttfb;
        row.ttfbCount += 1;
      }
      row.requestBytes += numberOrZero(record.requestPayloadBytes);
      row.responseBytes += numberOrZero(record.responseStreamBytes);
      if (record.outcome && record.outcome !== "completed") {
        row.errors += 1;
        errors += 1;
      }
    }
  }

  const resultRows = [...rows.values()].map((row) => {
    const sorted = (latencies.get(row.key) ?? []).sort((a, b) => a - b);
    const promptTokens = row.input + row.cacheRead;
    return {
      ...row,
      cacheHitRate: promptTokens > 0 ? row.cacheRead / promptTokens : null,
      avgDurationMs: row.calls > 0 ? row.durationSum / row.calls : null,
      p50DurationMs: percentile(sorted, 0.5),
      p95DurationMs: percentile(sorted, 0.95),
      avgTtfbMs: row.ttfbCount > 0 ? row.ttfbSum / row.ttfbCount : null,
      errorRate: row.calls > 0 ? row.errors / row.calls : null,
    };
  });

  resultRows.sort((a, b) => b.cost - a.cost || b.totalTokens - a.totalTokens || a.key.localeCompare(b.key));

  const totals = {
    turns,
    calls,
    errors,
    unpricedTurns,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: 0,
    requestBytes: 0,
    responseBytes: 0,
  };
  for (const row of resultRows) {
    totals.input += row.input;
    totals.output += row.output;
    totals.cacheRead += row.cacheRead;
    totals.cacheWrite += row.cacheWrite;
    totals.totalTokens += row.totalTokens;
    totals.cost += row.cost;
    totals.requestBytes += row.requestBytes;
    totals.responseBytes += row.responseBytes;
  }
  const totalPrompt = totals.input + totals.cacheRead;
  totals.cacheHitRate = totalPrompt > 0 ? totals.cacheRead / totalPrompt : null;

  const allDurations = resultRows.flatMap((row) => latencies.get(row.key) ?? []).sort((a, b) => a - b);
  totals.p50DurationMs = percentile(allDurations, 0.5);
  totals.p95DurationMs = percentile(allDurations, 0.95);
  totals.errorRate = totals.calls > 0 ? totals.errors / totals.calls : null;

  return {
    sinceMs,
    untilMs: now,
    by,
    rows: resultRows,
    totals,
    counts: { turns, calls, errors, unpricedTurns },
    context: aggregateContext(records.filter((record) => record.kind === "turn")),
  };
}

function sessionKeyFor(record) {
  return record.sessionKey || record.sessionId || "unknown";
}

function isoOrNull(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Per-session rollup with token, cache, cost, latency, and context-component
 * totals. This is the data behind `model-log sessions` and session reports.
 */
export function summarizeSessions(records, { sinceMs = 0, now = Date.now() } = {}) {
  const sessions = new Map();
  const allTurns = [];

  const ensure = (record) => {
    const key = sessionKeyFor(record);
    let session = sessions.get(key);
    if (!session) {
      session = {
        key,
        agentId: null,
        models: new Set(),
        firstMs: null,
        lastMs: null,
        turns: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: 0,
        unpricedTurns: 0,
        calls: 0,
        errors: 0,
        durations: [],
        ttfbSum: 0,
        ttfbCount: 0,
        maxPromptTokens: 0,
        contextTokenBudget: null,
        turnRecords: [],
      };
      sessions.set(key, session);
    }
    if (record.agentId) session.agentId ??= record.agentId;
    if (record.provider || record.model) session.models.add(`${record.provider ?? "?"}/${record.model ?? "?"}`);
    const ts = Date.parse(record.ts);
    if (Number.isFinite(ts)) {
      session.firstMs = session.firstMs === null ? ts : Math.min(session.firstMs, ts);
      session.lastMs = session.lastMs === null ? ts : Math.max(session.lastMs, ts);
    }
    return session;
  };

  for (const record of records) {
    const ts = Date.parse(record.ts);
    if (Number.isFinite(ts) && ts < sinceMs) continue;
    const session = ensure(record);
    if (record.kind === "turn") {
      session.turns += 1;
      const tokens = recordTokens(record);
      session.input += tokens.input;
      session.output += tokens.output;
      session.cacheRead += tokens.cacheRead;
      session.cacheWrite += tokens.cacheWrite;
      session.totalTokens += tokens.total;
      if (typeof record.cost?.total === "number" && Number.isFinite(record.cost.total)) {
        session.cost += record.cost.total;
      } else {
        session.unpricedTurns += 1;
      }
      const usedTokens =
        typeof record.contextUsedTokens === "number" && Number.isFinite(record.contextUsedTokens)
          ? record.contextUsedTokens
          : null;
      if (usedTokens !== null) {
        session.maxPromptTokens = Math.max(session.maxPromptTokens, usedTokens);
      }
      if (typeof record.contextTokenBudget === "number" && record.contextTokenBudget > 0) {
        session.contextTokenBudget = record.contextTokenBudget;
      }
      session.turnRecords.push(record);
      allTurns.push(record);
    } else if (record.kind === "call") {
      session.calls += 1;
      const duration = numberOrZero(record.durationMs);
      session.durations.push(duration);
      const ttfb = record.timeToFirstByteMs;
      if (typeof ttfb === "number" && Number.isFinite(ttfb)) {
        session.ttfbSum += ttfb;
        session.ttfbCount += 1;
      }
      if (record.outcome && record.outcome !== "completed") session.errors += 1;
    }
  }

  const rows = [...sessions.values()].map((session) => {
    const promptTokens = session.input + session.cacheRead;
    const durations = session.durations.sort((a, b) => a - b);
    return {
      key: session.key,
      agentId: session.agentId,
      models: [...session.models],
      firstTs: isoOrNull(session.firstMs),
      lastTs: isoOrNull(session.lastMs),
      turns: session.turns,
      input: session.input,
      output: session.output,
      cacheRead: session.cacheRead,
      cacheWrite: session.cacheWrite,
      totalTokens: session.totalTokens,
      cacheHitRate: promptTokens > 0 ? session.cacheRead / promptTokens : null,
      cost: session.cost,
      unpricedTurns: session.unpricedTurns,
      calls: session.calls,
      errors: session.errors,
      p50DurationMs: percentile(durations, 0.5),
      p95DurationMs: percentile(durations, 0.95),
      avgTtfbMs: session.ttfbCount > 0 ? session.ttfbSum / session.ttfbCount : null,
      errorRate: session.calls > 0 ? session.errors / session.calls : null,
      context: aggregateContext(session.turnRecords),
      contextWindow: {
        usedTokens: session.maxPromptTokens || null,
        budgetTokens: session.contextTokenBudget,
        usedPct:
          session.contextTokenBudget && session.maxPromptTokens > 0
            ? session.maxPromptTokens / session.contextTokenBudget
            : null,
      },
    };
  });

  rows.sort((a, b) => b.cost - a.cost || b.totalTokens - a.totalTokens || a.key.localeCompare(b.key));

  const totals = {
    sessions: rows.length,
    turns: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: 0,
    calls: 0,
    errors: 0,
    unpricedTurns: 0,
  };
  for (const row of rows) {
    totals.turns += row.turns;
    totals.input += row.input;
    totals.output += row.output;
    totals.cacheRead += row.cacheRead;
    totals.cacheWrite += row.cacheWrite;
    totals.totalTokens += row.totalTokens;
    totals.cost += row.cost;
    totals.calls += row.calls;
    totals.errors += row.errors;
    totals.unpricedTurns += row.unpricedTurns;
  }
  const promptTotal = totals.input + totals.cacheRead;
  totals.cacheHitRate = promptTotal > 0 ? totals.cacheRead / promptTotal : null;
  totals.context = aggregateContext(allTurns);

  return { sinceMs, untilMs: now, rows, totals, context: totals.context };
}

/** Detailed report for one session key/id, with recent turns. */
export function sessionReport(records, key, { sinceMs = 0, limit = 10 } = {}) {
  const target = String(key ?? "").trim();
  if (!target) return null;

  // Exact keys win; otherwise accept a unique substring so truncated session
  // labels (CLI table / chat) remain usable.
  const aliases = new Set();
  for (const record of records) {
    if (record.sessionKey) aliases.add(record.sessionKey);
    if (record.sessionId) aliases.add(record.sessionId);
  }
  let resolvedKey = target;
  if (!aliases.has(target)) {
    const matches = [...aliases].filter((candidate) => candidate.toLowerCase().includes(target.toLowerCase()));
    if (matches.length !== 1) return null;
    resolvedKey = matches[0];
  }

  const matched = records.filter(
    (record) => record.sessionKey === resolvedKey || record.sessionId === resolvedKey,
  );
  if (matched.length === 0) return null;

  const summary = summarizeSessions(matched, { sinceMs });
  const session = summary.rows[0];
  const recentTurns = matched
    .filter((record) => record.kind === "turn")
    .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))
    .slice(0, Math.max(1, limit));

  return { session, resolvedKey, recentTurns, context: session?.context ?? null, sinceMs, untilMs: summary.untilMs };
}

export function latestTurns(records, limit = 10) {
  return records.filter((record) => record.kind === "turn").slice(-limit).reverse();
}

export function latestCalls(records, limit = 10) {
  return records.filter((record) => record.kind === "call").slice(-limit).reverse();
}
