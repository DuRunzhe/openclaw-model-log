#!/usr/bin/env node
/**
 * Development loop for the Model Log plugin.
 *
 *   node scripts/dev.mjs          # watch source, test, lint, reload, inspect, doctor
 *   node scripts/dev.mjs --once   # run the loop once and exit
 *
 * The Gateway loads plugin code once per generation, so source edits need
 * `openclaw plugins reload model-log`. This script does that for you and refuses
 * to reload when unit tests fail.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OPENCLAW = process.env.OPENCLAW_BIN || "openclaw";
const ONCE = process.argv.includes("--once");
const PLUGIN_ID = "model-log";

function run(label, command, args, { capture = false } = {}) {
  process.stdout.write(`\n▶ ${label}\n`);
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: capture ? "utf8" : undefined,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    env: process.env,
  });
  if (result.error) {
    process.stderr.write(`✗ ${label}: ${result.error.message}\n`);
    return { ok: false, stdout: "", stderr: "" };
  }
  if (capture) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
  const ok = result.status === 0;
  if (!ok) process.stderr.write(`✗ ${label} exited with ${result.status}\n`);
  return { ok, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function inspectRuntime() {
  const result = spawnSync(OPENCLAW, ["plugins", "inspect", PLUGIN_ID, "--runtime", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
    env: process.env,
  });
  if (result.error || result.status !== 0) {
    process.stderr.write(`✗ inspect failed: ${result.error?.message ?? result.stderr}\n`);
    return;
  }
  try {
    const plugin = JSON.parse(result.stdout).plugin;
    process.stdout.write(
      `✓ ${plugin.version} · ${plugin.status} · hooks ${plugin.hookCount} · cli ${(plugin.cliCommands ?? []).join(",") || "—"} · commands ${(plugin.commands ?? []).join(",") || "—"}\n`,
    );
  } catch {
    process.stdout.write(result.stdout);
  }
}

function cycle(reason) {
  process.stdout.write(`\n=== ${reason} · ${new Date().toLocaleTimeString()} ===\n`);
  const hasTests = fs.existsSync(path.join(ROOT, "test"));
  const tests = hasTests ? run("unit tests", "node", ["--test", "test/"]) : { ok: true };
  if (!tests.ok) {
    process.stderr.write("Tests failed; skipping reload so the running Gateway keeps the last good generation.\n");
    return;
  }
  run("plugin lint", OPENCLAW, ["plugins", "lint", "--root", "."]);
  const reload = run("reload plugin", OPENCLAW, ["plugins", "reload", PLUGIN_ID]);
  if (!reload.ok) {
    process.stderr.write(
      "Reload failed. A long-running turn can hold the previous generation; retry after it finishes.\n",
    );
    return;
  }
  inspectRuntime();
  run("doctor", OPENCLAW, ["model-log", "doctor", "--since", "7d"]);
  process.stdout.write("\nNext: send a turn and inspect it, e.g.\n");
  process.stdout.write('  openclaw agent --agent main --session-key agent:main:model-log-dev -m "ping"\n');
  process.stdout.write("  openclaw model-log sessions agent:main:model-log-dev\n");
}

function watch() {
  const watchRoots = ["index.js", "openclaw.plugin.json", "package.json", "src", "test"];
  let timer;
  let last = 0;

  const trigger = (filename) => {
    const name = String(filename ?? "");
    if (name.includes("node_modules") || name.includes(".git")) return;
    const now = Date.now();
    if (now - last < 250) return;
    last = now;
    clearTimeout(timer);
    timer = setTimeout(() => cycle(`changed: ${name || "source"}`), 350);
  };

  for (const entry of watchRoots) {
    const target = path.join(ROOT, entry);
    if (!fs.existsSync(target)) continue;
    try {
      fs.watch(target, { recursive: fs.statSync(target).isDirectory() }, (_event, filename) => trigger(filename));
    } catch (error) {
      process.stderr.write(`watch ${entry} failed: ${error.message}\n`);
    }
  }
  process.stdout.write("Watching index.js, src/, test/, openclaw.plugin.json, package.json (Ctrl+C to stop)\n");
}

cycle("initial build");
if (!ONCE) watch();
else process.exit(0);
