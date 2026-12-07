import { createTranslator, normalizeLanguage } from "./i18n.js";
import { createMoneyFormatter, normalizeCurrency, resolveRate } from "./money.js";

/**
 * Resolve per-invocation display settings: language, currency, and the
 * effective rate. `--lang`, `--currency`, and `--rate` override saved config.
 */
export function resolveDisplay(opts = {}, cfg = {}) {
  const requestedLanguage = opts.lang;
  const language = normalizeLanguage(requestedLanguage) ?? normalizeLanguage(cfg.language) ?? "en";
  if (requestedLanguage !== undefined && normalizeLanguage(requestedLanguage) === undefined) {
    const fallback = createTranslator(normalizeLanguage(cfg.language) ?? "en");
    throw new Error(fallback("language.invalid", { value: requestedLanguage }));
  }
  const t = createTranslator(language);

  const requestedCurrency = opts.currency;
  const currency = normalizeCurrency(requestedCurrency) ?? normalizeCurrency(cfg.currency) ?? "USD";
  if (requestedCurrency !== undefined && normalizeCurrency(requestedCurrency) === undefined) {
    throw new Error(t("currency.invalid", { value: requestedCurrency }));
  }

  const rates = { ...(cfg.currencyRates ?? {}) };
  if (opts.rate !== undefined) {
    const rate = Number(opts.rate);
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error(t("error.invalidRate", { value: opts.rate }));
    }
    rates[currency] = rate;
  }

  if (!resolveRate(currency, rates) && requestedCurrency !== undefined) {
    throw new Error(t("currency.noRate", { code: currency }));
  }

  return {
    language,
    t,
    currency,
    rates,
    money: createMoneyFormatter({ currency, rates }),
  };
}
