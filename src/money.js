import { asCount, isPlainObject } from "./util.js";

/**
 * Display currencies. Rates are units per 1 USD and are intentionally local
 * settings: model prices in records stay USD, currency choice only affects
 * presentation. Operators can override every rate from config or `--rate`.
 */
export const CURRENCIES = {
  USD: { symbol: "$", label: "US Dollar" },
  CNY: { symbol: "¥", label: "Chinese Yuan" },
  TWD: { symbol: "NT$", label: "New Taiwan Dollar" },
  HKD: { symbol: "HK$", label: "Hong Kong Dollar" },
  EUR: { symbol: "€", label: "Euro" },
  JPY: { symbol: "¥", label: "Japanese Yen" },
  GBP: { symbol: "£", label: "British Pound" },
};

export const CURRENCY_CODES = Object.keys(CURRENCIES);

/** Approximate fallback rates (units per USD); override for accurate billing. */
export const DEFAULT_RATES = {
  USD: 1,
  CNY: 7.2,
  TWD: 32,
  HKD: 7.8,
  EUR: 0.92,
  JPY: 150,
  GBP: 0.79,
};

export function normalizeCurrency(value) {
  const raw = String(value ?? "").trim().toUpperCase();
  if (!raw) return undefined;
  return CURRENCIES[raw] ? raw : undefined;
}

/** Normalize a config rate map. Invalid/negative entries are ignored. */
export function normalizeCurrencyRates(raw) {
  if (!isPlainObject(raw)) return {};
  const rates = {};
  for (const [code, value] of Object.entries(raw)) {
    const currency = normalizeCurrency(code);
    const rate = asCount(value);
    if (!currency || rate === undefined || rate <= 0) continue;
    rates[currency] = rate;
  }
  return rates;
}

export function resolveRate(currency, rates = {}, fallbackToDefault = true) {
  const code = normalizeCurrency(currency) ?? "USD";
  const explicit = rates?.[code];
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) return explicit;
  if (fallbackToDefault) {
    const fallback = DEFAULT_RATES[code];
    if (typeof fallback === "number" && fallback > 0) return fallback;
  }
  return undefined;
}

function decimalPlaces(value) {
  if (!Number.isFinite(value)) return 2;
  if (value >= 1) return 2;
  if (value >= 0.01) return 4;
  return 6;
}

/**
 * Create a presentation formatter. `format(usd)` converts USD to the display
 * currency; `formatUsd` is useful when a caller explicitly wants raw USD.
 */
export function createMoneyFormatter({ currency = "USD", rates = {} } = {}) {
  const code = normalizeCurrency(currency) ?? "USD";
  const meta = CURRENCIES[code];
  const rate = resolveRate(code, rates) ?? 1;

  const formatConverted = (value) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return "—";
    const digits = decimalPlaces(value);
    if (value === 0) return `${meta.symbol}0`;
    return `${meta.symbol}${value.toFixed(digits)}`;
  };

  return {
    code,
    symbol: meta.symbol,
    rate,
    convert(usd) {
      if (typeof usd !== "number" || !Number.isFinite(usd)) return null;
      return usd * rate;
    },
    format(usd) {
      if (typeof usd !== "number" || !Number.isFinite(usd)) return "—";
      return formatConverted(usd * rate);
    },
    formatConverted,
    /** "1 USD = 7.2 CNY" style metadata for settings output. */
    rateLabel() {
      return `1 USD = ${rate} ${code}`;
    },
  };
}

/** Backwards-compatible USD formatter. */
export function formatUsd(value) {
  return createMoneyFormatter({ currency: "USD", rates: { USD: 1 } }).format(value);
}
