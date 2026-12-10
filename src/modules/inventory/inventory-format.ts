// Pure display helpers for inventory quantities and unit costs; safe in client bundles.

export function formatUnitCostMicros(value: number, currency = "AED") {
  return `${currency} ${(value / 1_000_000).toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}`;
}

export function formatQuantityMicros(value: number) {
  const sign = value < 0 ? "-" : "";
  const absolute = Math.abs(value);
  const whole = Math.floor(absolute / 10_000);
  const fraction = String(absolute % 10_000).padStart(4, "0").replace(/0+$/, "");
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}
