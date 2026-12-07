import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import { localDateKey } from "./util.js";

export const BILLING_PREFIX = "billing-";

export function billingFileName(date) {
  return `${BILLING_PREFIX}${localDateKey(date)}.jsonl`;
}

export function listBillingFiles(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.startsWith(BILLING_PREFIX) && entry.name.endsWith(".jsonl"))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** Append-only billing snapshot writer, serialized like the usage store. */
export class BillingWriter {
  constructor({ dir, logger }) {
    this.dir = dir;
    this.logger = logger;
    this.chain = Promise.resolve();
    this.dirReady = false;
  }

  async ensureDir() {
    if (this.dirReady) return;
    await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
    this.dirReady = true;
  }

  append(record) {
    const line = `${JSON.stringify(record)}\n`;
    this.chain = this.chain
      .then(async () => {
        await this.ensureDir();
        await fsp.appendFile(path.join(this.dir, billingFileName(record.ts ?? new Date())), line, { mode: 0o600 });
      })
      .catch((error) => {
        this.logger?.warn?.(`[model-log] failed to append billing snapshot: ${error instanceof Error ? error.message : String(error)}`);
      });
    return this.chain;
  }

  async flush() {
    await this.chain.catch(() => undefined);
  }

  async prune(retentionDays, now = Date.now()) {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) return [];
    const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
    const removed = [];
    for (const name of listBillingFiles(this.dir)) {
      const match = /^billing-(\d{4})-(\d{2})-(\d{2})\.jsonl$/.exec(name);
      if (!match) continue;
      const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      const endOfDay = date.getTime() + 86_400_000 - 1;
      if (endOfDay >= cutoff) continue;
      try {
        await fsp.unlink(path.join(this.dir, name));
        removed.push(name);
      } catch (error) {
        this.logger?.warn?.(`[model-log] failed to prune billing ${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return removed;
  }
}

/** Latest snapshot per provider + currency + kind, newest file first. */
export function readBillingLatest(dir, { maxFiles = 7 } = {}) {
  const files = listBillingFiles(dir).slice(-Math.max(1, maxFiles));
  const latest = new Map();
  for (const name of files) {
    let text;
    try {
      text = fs.readFileSync(path.join(dir, name), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let record;
      try {
        record = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!record || record.kind !== "billing" || !record.provider) continue;
      const key = `${record.provider}|${record.currency ?? ""}|${record.billingKind ?? ""}`;
      const previous = latest.get(key);
      if (!previous || Date.parse(record.ts) >= Date.parse(previous.ts)) latest.set(key, record);
    }
  }
  return [...latest.values()].sort((a, b) => a.provider.localeCompare(b.provider) || String(a.currency).localeCompare(String(b.currency)));
}
