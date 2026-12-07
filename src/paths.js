import os from "node:os";
import path from "node:path";

import { asTrimmedString } from "./util.js";

export function expandHome(input) {
  if (typeof input !== "string" || !input.startsWith("~")) return input;
  if (input === "~") return os.homedir();
  if (input.startsWith("~/") || input.startsWith("~\\")) return path.join(os.homedir(), input.slice(2));
  return input;
}

/** Resolve the OpenClaw state directory (e.g. ~/.openclaw) without host internals. */
export function resolveStateDir(api) {
  try {
    const resolved = api?.runtime?.state?.resolveStateDir?.(process.env);
    if (typeof resolved === "string" && resolved.trim()) return resolved;
  } catch {
    // Metadata-only registration paths intentionally have no runtime.
  }
  const fromEnv = asTrimmedString(process.env.OPENCLAW_STATE_DIR);
  if (fromEnv) return path.resolve(expandHome(fromEnv));
  return path.join(os.homedir(), ".openclaw");
}

export function resolveLogDir(cfg, api) {
  if (cfg.logDir) {
    const expanded = expandHome(cfg.logDir);
    return path.isAbsolute(expanded) ? path.normalize(expanded) : path.join(resolveStateDir(api), expanded);
  }
  return path.join(resolveStateDir(api), "model-log");
}
