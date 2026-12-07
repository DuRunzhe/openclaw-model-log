import { asCount, asTrimmedString, clamp, isPlainObject } from "./util.js";
import { normalizeLanguage } from "./i18n.js";
import { normalizeCurrency, normalizeCurrencyRates } from "./money.js";

export const DEFAULT_RETENTION_DAYS = 90;
export const DEFAULT_PROMPT_PREVIEW_CHARS = 120;

function normalizeBillingConfig(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const refresh = asCount(source.refreshMinutes);
  const timeout = asCount(source.timeoutMs);
  return {
    enabled: source.enabled !== false,
    refreshMinutes: refresh === undefined ? 30 : clamp(Math.floor(refresh), 0, 1440),
    timeoutMs: timeout === undefined ? 8000 : clamp(Math.floor(timeout), 1000, 60000),
    include: Array.isArray(source.include)
      ? source.include.map((entry) => String(entry).trim().toLowerCase()).filter(Boolean)
      : [],
  };
}

/**
 * Normalize untrusted `plugins.entries.model-log.config` into the shape used by
 * the recorder. Missing values fall back to privacy-preserving defaults.
 */
export function readPluginConfig(raw) {
  const source = isPlainObject(raw) ? raw : {};

  const retentionDays = asCount(source.retentionDays);
  const previewChars = asCount(source.promptPreviewChars);
  const charsPerToken = asCount(source.charsPerToken);

  return {
    logDir: asTrimmedString(source.logDir) || null,
    retentionDays: retentionDays === undefined ? DEFAULT_RETENTION_DAYS : retentionDays,
    trackCalls: source.trackCalls !== false,
    capturePromptText: source.capturePromptText === true,
    promptPreviewChars:
      previewChars === undefined ? DEFAULT_PROMPT_PREVIEW_CHARS : clamp(Math.floor(previewChars), 0, 2000),
    charsPerToken: charsPerToken === undefined ? 4 : clamp(charsPerToken, 1, 16),
    language: normalizeLanguage(source.language) ?? "en",
    currency: normalizeCurrency(source.currency) ?? "USD",
    currencyRates: normalizeCurrencyRates(source.currencyRates),
    billing: normalizeBillingConfig(source.billing),
    pricing: isPlainObject(source.pricing) ? source.pricing : {},
  };
}
