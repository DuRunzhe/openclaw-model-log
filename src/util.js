/**
 * Small, dependency-free helpers shared by the recorder, pricing, and CLI code.
 * Everything here must stay synchronous and side-effect free so it can be used
 * from hook handlers and CLI actions alike.
 */

export const PLUGIN_ID = "model-log";
export const PLUGIN_NAME = "Model Log";
export const PLUGIN_VERSION = "0.0.1";
export const RECORD_SCHEMA_VERSION = 1;

export function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value) {
  return typeof value === "string" ? value : "";
}

export function asTrimmedString(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Coerce a value to a finite, non-negative number.
 * Returns undefined for null/undefined/NaN/Infinity/negative values.
 */
export function asCount(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

export function asPositiveInt(value, fallback) {
  const n = asCount(value);
  if (n === undefined || n <= 0) return fallback;
  return Math.floor(n);
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function roundNumber(value, digits = 10) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function errorText(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Local calendar date key, e.g. 2026-11-29. Log files are bucketed by local day. */
export function localDateKey(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "unknown";
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Start of the local calendar day containing `date`, in epoch ms. */
export function startOfLocalDay(date) {
  const d = date instanceof Date ? new Date(date.getTime()) : new Date(date);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function localStamp(date) {
  const d = date instanceof Date ? date : new Date(date);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

/** Strip control characters and collapse whitespace for safe single-line previews. */
export function singleLine(text, maxChars) {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return "";
  // Bound the work before normalizing: prompts can be megabytes.
  const bounded = String(text).slice(0, Math.max(64, maxChars * 8));
  const normalized = bounded
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(0, maxChars - 1))}…`;
}
