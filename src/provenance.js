/**
 * Shared provenance vocabulary. Human output uses the short bracket markers
 * documented in README; JSON output uses the machine-readable object below.
 */
export const PROVENANCE_JSON = Object.freeze({
  usage: "provider-reported-via-openclaw",
  cost: "local-price-estimate",
  costUnit: "USD",
  cacheHitRate: "derived-from-reported-usage",
  context: "estimated-chars-proportional",
  timing: "host-measured",
  counts: "host-recorded-events",
  billing: "official-provider-api",
});

export function provenanceLegend(t) {
  return t("provenance.legend");
}

export function mark(label, kind) {
  return `${label}[${kind}]`;
}


/** Attach provenance when a record does not already carry it. */
export function ensureProvenance(record) {
  if (!record || typeof record !== "object") return record;
  if (record.provenance && typeof record.provenance === "object") return record;
  if (record.kind === "call") {
    return { ...record, provenance: { timing: "host-measured", outcome: "host-measured", usage: "not-in-call-event" } };
  }
  const cost = record.cost ?? {};
  const costSource =
    cost.status === "recorded"
      ? "host-recorded-last-call"
      : cost.status === "unavailable"
        ? "unavailable"
        : "local-price-estimate";
  const context = record.contextBreakdown
    ? record.contextBreakdown.attribution === "proportional"
      ? "estimated-chars-scaled"
      : "estimated-chars"
    : "not-recorded";
  return {
    ...record,
    provenance: {
      usage: record.usage ? "provider-reported" : "unavailable",
      timing: "host-measured",
      cost: costSource,
      cacheHitRate: record.usage ? "derived" : "unavailable",
      context,
    },
  };
}
