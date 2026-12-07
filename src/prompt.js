import readline from "node:readline";

import { formatLocalTime } from "./format.js";
import { createTranslator } from "./i18n.js";
import { createMoneyFormatter } from "./money.js";
import { provenanceLegend } from "./provenance.js";
import { padEndDisplay, truncateDisplay } from "./width.js";

const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";
const CLEAR_LINE = "\x1b[2K";
const CLEAR_DOWN = "\x1b[J";
const MAX_VISIBLE = 10;

export function canPrompt() {
  if (process.env.OPENCLAW_MODEL_LOG_NO_PROMPT === "1") return false;
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

function formatCandidate(row, { t, money, width }) {
  const keyWidth = Math.max(12, Math.min(52, width - 42));
  const turns = t("prompt.turns", { count: row.turns });
  const time = row.lastTs ? formatLocalTime(row.lastTs) : "—";
  const cost = money.format(row.cost);
  const line = `${padEndDisplay(truncateDisplay(row.key, keyWidth), keyWidth)}  ${padEndDisplay(`${turns} [M]`, 12)}  ${time}  ${cost} [E]`;
  return truncateDisplay(line, width);
}

export function formatSessionCandidates(rows, options = {}) {
  const t = options.t ?? createTranslator("en");
  const money = options.money ?? createMoneyFormatter({ currency: "USD", rates: { USD: 1 } });
  if (!Array.isArray(rows) || rows.length === 0) return t("prompt.noSessions");
  const width = Math.max(40, Math.min(process.stdout.columns || 100, 140));
  const maxRows = Number.isInteger(options.maxRows) && options.maxRows > 0 ? options.maxRows : 20;
  const visible = rows.slice(0, maxRows);
  const lines = [t("prompt.candidatesTitle")];
  visible.forEach((row, index) => {
    lines.push(`  ${String(index + 1).padStart(2)}. ${formatCandidate(row, { t, money, width })}`);
  });
  if (rows.length > visible.length) {
    lines.push(t("prompt.moreCandidates", { count: rows.length - visible.length }));
  }
  lines.push("");
  lines.push(provenanceLegend(t));
  lines.push(t("prompt.useCommand"));
  return lines.join("\n");
}

/**
 * Arrow-key session picker for a TTY. Resolves to the selected row, or null on
 * Esc/Ctrl+C. When stdin/stdout are not TTYs the caller should print candidates
 * instead of calling this.
 */
export async function selectSession(rows, options = {}) {
  const t = options.t ?? createTranslator("en");
  const money = options.money ?? createMoneyFormatter({ currency: "USD", rates: { USD: 1 } });
  if (!Array.isArray(rows) || rows.length === 0) return null;

  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    const width = Math.max(40, Math.min(stdout.columns || 100, 140));
    let cursor = 0;
    let offset = 0;
    let rendered = 0;
    let finished = false;

    readline.emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.resume();
    stdout.write(HIDE_CURSOR);

    const visibleCount = Math.min(MAX_VISIBLE, rows.length);

    const ensureVisible = () => {
      if (cursor < offset) offset = cursor;
      if (cursor >= offset + visibleCount) offset = cursor - visibleCount + 1;
    };

    const draw = () => {
      const visible = rows.slice(offset, offset + visibleCount);
      const lines = [truncateDisplay(t("prompt.selectSession"), width)];
      visible.forEach((row, index) => {
        const absolute = offset + index;
        const selected = absolute === cursor;
        const raw = `${selected ? "❯ " : "  "}${formatCandidate(row, { t, money, width })}`;
        const line = truncateDisplay(raw, width);
        lines.push(selected ? `\x1b[7m${line}\x1b[0m` : line);
      });
      lines.push(truncateDisplay(t("prompt.scroll"), width));
      lines.push(truncateDisplay(t("provenance.short"), width));
      if (rendered > 0) stdout.write(`\x1b[${rendered}A`);
      for (const line of lines) stdout.write(`${CLEAR_LINE}${line}\n`);
      rendered = lines.length;
    };

    const cleanup = (value) => {
      if (finished) return;
      finished = true;
      stdin.removeListener("keypress", onKey);
      stdout.removeListener("resize", onResize);
      if (rendered > 0) {
        // Move to the first selector line and erase the whole picker area, so
        // the report starts where the prompt was instead of after blank lines.
        stdout.write(`\x1b[${rendered}A${CLEAR_DOWN}`);
      }
      stdout.write(SHOW_CURSOR);
      try {
        stdin.setRawMode(false);
      } catch {
        // stdin may already be closed in tests/pipes.
      }
      stdin.pause();
      resolve(value);
    };

    const onResize = () => {
      // Re-render at the new width.
      rendered = 0;
      draw();
    };

    const onKey = (str, key = {}) => {
      if (key.ctrl && key.name === "c") return cleanup(null);
      if (key.name === "escape" || key.name === "q") return cleanup(null);
      if (key.name === "up" || key.name === "k") {
        cursor = (cursor - 1 + rows.length) % rows.length;
        ensureVisible();
        return draw();
      }
      if (key.name === "down" || key.name === "j") {
        cursor = (cursor + 1) % rows.length;
        ensureVisible();
        return draw();
      }
      if (key.name === "return" || key.name === "enter") {
        return cleanup(rows[cursor] ?? null);
      }
      const numeric = Number(str);
      if (Number.isInteger(numeric) && numeric >= 1 && numeric <= visibleCount) {
        cursor = offset + numeric - 1;
        return cleanup(rows[cursor] ?? null);
      }
      return undefined;
    };

    stdout.on("resize", onResize);
    stdin.on("keypress", onKey);
    ensureVisible();
    draw();
  });
}
