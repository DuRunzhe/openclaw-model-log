import { CURRENCIES } from "./money.js";
import { formatLocalTime } from "./format.js";
import { renderTable } from "./format.js";
import { provenanceLegend } from "./provenance.js";

function amountDigits(value, currency) {
  if (currency === "JPY") return 0;
  if (!Number.isFinite(value)) return 2;
  if (value >= 1) return 2;
  if (value >= 0.01) return 4;
  return 6;
}

export function formatOfficialAmount(value, currency = "USD") {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const code = String(currency ?? "USD").toUpperCase();
  const symbol = CURRENCIES[code]?.symbol ?? `${code} `;
  const digits = amountDigits(value, code);
  return `${symbol}${value.toFixed(digits)} ${code}`;
}

function compactAmount(value, currency) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const code = String(currency ?? "USD").toUpperCase();
  const symbol = CURRENCIES[code]?.symbol ?? `${code} `;
  const digits = amountDigits(value, code);
  return `${symbol}${value.toFixed(digits)}`;
}

function snapshotSummary(snapshot, t) {
  const currency = snapshot.currency ?? "USD";
  const kind = snapshot.billingKind ?? snapshot.kind;
  if (kind === "cost") {
    return `${snapshot.provider} ${formatOfficialAmount(snapshot.spend, currency)}/${t("billing.period30d")}`;
  }
  if (kind === "credits") {
    const used = compactAmount(snapshot.usage, currency);
    const credits = compactAmount(snapshot.credits, currency);
    const suffix = used || credits ? ` (${t("billing.usage")} ${used ?? "—"} / ${t("billing.credits")} ${credits ?? "—"})` : "";
    return `${snapshot.provider} ${formatOfficialAmount(snapshot.balance, currency)}${suffix}`;
  }
  return `${snapshot.provider} ${formatOfficialAmount(snapshot.balance, currency)}`;
}

/** Compact one-line official summary used by summary/chat output. */
export function formatBillingLine(snapshots, t) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return null;
  const healthy = snapshots.filter((snapshot) => snapshot.status === "ok" || snapshot.status === undefined);
  if (healthy.length === 0) return null;
  return t("billing.officialLine", { items: healthy.map((snapshot) => snapshotSummary(snapshot, t)).join(" · ") });
}

export function formatBillingTable(snapshots, t) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return null;
  const headers = [
    `${t("billing.provider")}[O]`,
    `${t("billing.type")}[O]`,
    `${t("billing.currency")}[O]`,
    `${t("billing.balance")}[O]`,
    `${t("billing.spend")}[O]`,
    `${t("billing.updated")}[M]`,
    `${t("billing.status")}[O]`,
  ];
  const rows = snapshots.map((snapshot) => {
    const kind = snapshot.billingKind ?? snapshot.kind;
    const displayKind = kind === "cost" || kind === "credits" ? kind : "balance";
    const kindLabel = t(`billing.kind.${displayKind}`);
    const balance = formatOfficialAmount(snapshot.balance, snapshot.currency);
    let spend = "—";
    if (kind === "cost") spend = `${formatOfficialAmount(snapshot.spend, snapshot.currency)} / ${snapshot.periodDays ?? 30}d`;
    if (kind === "credits") {
      spend = `${t("billing.usage")} ${formatOfficialAmount(snapshot.usage, snapshot.currency)} / ${t("billing.credits")} ${formatOfficialAmount(snapshot.credits, snapshot.currency)}`;
    }
    const statusKey =
      snapshot.status === "error"
        ? "billing.error"
        : snapshot.status === "missing-key"
          ? "billing.missingKey"
          : snapshot.status === "unsupported"
            ? "billing.unsupported"
            : "billing.ok";
    const status =
      snapshot.status === "error"
        ? `${t(statusKey)}: ${snapshot.error ?? ""}`
        : t(statusKey);
    return [
      snapshot.provider,
      kindLabel,
      snapshot.currency ?? "—",
      balance,
      spend,
      snapshot.ts ? formatLocalTime(snapshot.ts) : "—",
      status,
    ];
  });
  return renderTable(headers, rows, ["left", "left", "left", "right", "right", "left", "left"]);
}

export function billingFooter(t) {
  return provenanceLegend(t);
}
