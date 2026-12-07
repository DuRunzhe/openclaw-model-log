import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import { ensureProvenance } from "./provenance.js";
import { localDateKey } from "./util.js";

export const LOG_FILE_PREFIX = "usage-";
export const LOG_FILE_SUFFIX = ".jsonl";

export function logFileName(date) {
  return `${LOG_FILE_PREFIX}${localDateKey(date)}${LOG_FILE_SUFFIX}`;
}

export function isLogFileName(name) {
  return name.startsWith(LOG_FILE_PREFIX) && name.endsWith(LOG_FILE_SUFFIX);
}

export function dateKeyFromFileName(name) {
  const match = /^usage-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name);
  return match ? match[1] : undefined;
}

export function listLogFiles(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && isLogFileName(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

export function parseDateKey(key) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key ?? ""));
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return undefined;
  return date;
}

/** Select daily files whose local date is on/after the `since` instant. */
export function selectFilesSince(dir, sinceMs) {
  const files = listLogFiles(dir);
  if (!Number.isFinite(sinceMs) || sinceMs <= 0) return files;
  const since = new Date(sinceMs);
  const sinceDay = new Date(since.getFullYear(), since.getMonth(), since.getDate()).getTime();
  return files.filter((name) => {
    const date = parseDateKey(dateKeyFromFileName(name));
    if (!date) return true;
    return date.getTime() >= sinceDay;
  });
}

/**
 * Append-only JSONL store. Writes are serialized through a promise chain so
 * concurrent hook deliveries cannot interleave partial lines.
 */
export class JsonlStore {
  constructor({ dir, logger }) {
    this.dir = dir;
    this.logger = logger;
    this.chain = Promise.resolve();
    this.pending = 0;
    this.dirReady = false;
  }

  async ensureDir() {
    if (this.dirReady) return;
    await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
    this.dirReady = true;
  }

  /** Queue one record; never rejects, and never blocks the caller. */
  append(record) {
    const line = `${JSON.stringify(record)}\n`;
    this.pending += 1;
    this.chain = this.chain
      .then(async () => {
        await this.ensureDir();
        const file = path.join(this.dir, logFileName(record.ts ?? new Date()));
        await fsp.appendFile(file, line, { mode: 0o600 });
      })
      .catch((error) => {
        this.logger?.warn?.(`[model-log] failed to append record: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        this.pending -= 1;
      });
    return this.chain;
  }

  async flush() {
    await this.chain.catch(() => undefined);
  }

  /** Delete daily files older than `retentionDays`. 0 or negative keeps forever. */
  async prune(retentionDays, now = Date.now()) {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) return [];
    const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
    const removed = [];
    for (const name of listLogFiles(this.dir)) {
      const date = parseDateKey(dateKeyFromFileName(name));
      if (!date) continue;
      // Keep the whole final day: compare the end of that day.
      const endOfDay = date.getTime() + 24 * 60 * 60 * 1000 - 1;
      if (endOfDay >= cutoff) continue;
      try {
        await fsp.unlink(path.join(this.dir, name));
        removed.push(name);
      } catch (error) {
        this.logger?.warn?.(`[model-log] failed to prune ${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return removed;
  }
}

/**
 * Read records for reporting. Invalid JSON lines are skipped and counted so a
 * torn write cannot break the CLI.
 */
export function readRecords(dir, { sinceMs = 0, files } = {}) {
  const selected = files ?? selectFilesSince(dir, sinceMs);
  const records = [];
  let invalid = 0;
  let bytes = 0;

  for (const name of selected) {
    let text;
    try {
      text = fs.readFileSync(path.join(dir, name), "utf8");
    } catch {
      continue;
    }
    bytes += text.length;
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let record;
      try {
        record = JSON.parse(trimmed);
      } catch {
        invalid += 1;
        continue;
      }
      if (!record || typeof record !== "object") {
        invalid += 1;
        continue;
      }
      const ts = Date.parse(record.ts);
      if (Number.isFinite(ts) && ts < sinceMs) continue;
      records.push(ensureProvenance(record));
    }
  }

  records.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  return { records, files: selected, invalid, bytes };
}
