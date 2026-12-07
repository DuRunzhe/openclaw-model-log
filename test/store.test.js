import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { JsonlStore, listLogFiles, readRecords, selectFilesSince } from "../src/store.js";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "model-log-store-"));
}

test("JsonlStore appends one JSON object per line and reads them back", async () => {
  const dir = tempDir();
  const store = new JsonlStore({ dir, logger: undefined });
  await store.append({ kind: "turn", ts: new Date(2026, 10, 29, 10, 0, 0).toISOString(), usage: { input: 1 } });
  await store.append({ kind: "call", ts: new Date(2026, 10, 29, 10, 1, 0).toISOString(), durationMs: 10 });
  await store.flush();

  const files = listLogFiles(dir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^usage-\d{4}-\d{2}-\d{2}\.jsonl$/);

  const { records, invalid } = readRecords(dir, { sinceMs: 0 });
  assert.equal(invalid, 0);
  assert.equal(records.length, 2);
  assert.equal(records[0].kind, "turn");
  assert.equal(records[1].kind, "call");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("readRecords skips corrupt lines and filters by timestamp", async () => {
  const dir = tempDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "usage-2026-11-29.jsonl");
  fs.writeFileSync(
    file,
    [
      JSON.stringify({ kind: "turn", ts: "2026-11-29T01:00:00.000Z", usage: { input: 1 } }),
      "{not json",
      JSON.stringify({ kind: "turn", ts: "2026-11-28T01:00:00.000Z", usage: { input: 2 } }),
      "",
    ].join("\n"),
  );

  const { records, invalid } = readRecords(dir, { sinceMs: Date.parse("2026-11-29T00:00:00.000Z") });
  assert.equal(invalid, 1);
  assert.equal(records.length, 1);
  assert.equal(records[0].usage.input, 1);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("selectFilesSince keeps files on/after the since day", async () => {
  const dir = tempDir();
  fs.mkdirSync(dir, { recursive: true });
  for (const day of ["2026-11-25", "2026-11-28", "2026-11-29"]) {
    fs.writeFileSync(path.join(dir, `usage-${day}.jsonl`), "");
  }
  const selected = selectFilesSince(dir, new Date(2026, 10, 28, 12, 0, 0).getTime());
  assert.deepEqual(selected, ["usage-2026-11-28.jsonl", "usage-2026-11-29.jsonl"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("JsonlStore.prune removes old daily files only", async () => {
  const dir = tempDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "usage-2020-01-01.jsonl"), "{}\n");
  fs.writeFileSync(path.join(dir, "usage-2026-11-29.jsonl"), "{}\n");
  fs.writeFileSync(path.join(dir, "notes.txt"), "keep me");

  const store = new JsonlStore({ dir, logger: undefined });
  const removed = await store.prune(30, new Date(2026, 10, 29, 12, 0, 0).getTime());
  assert.deepEqual(removed, ["usage-2020-01-01.jsonl"]);
  assert.deepEqual(listLogFiles(dir), ["usage-2026-11-29.jsonl"]);
  assert.equal(fs.existsSync(path.join(dir, "notes.txt")), true);

  fs.rmSync(dir, { recursive: true, force: true });
});
