// Pure display helpers for inventory quantities and unit costs; safe in client bundles.
import { getCurrencyMinorUnit } from "@/core/format";

const unitCostFormatters = new Map<string, Intl.NumberFormat>();

/**
 * A unit cost (micros of the currency) as money: at least the currency's own
 * decimals ("AED 3.00", like every other amount), more when the cost has them
 * ("AED 3.125"), up to six.
 */
export function formatUnitCostMicros(value: number, currency = "AED") {
  let format = unitCostFormatters.get(currency);
  if (!format) {
    format = new Intl.NumberFormat("en-AE", {
      style: "currency",
      currency,
      currencyDisplay: "code",
      minimumFractionDigits: getCurrencyMinorUnit(currency),
      maximumFractionDigits: 6,
    });
    unitCostFormatters.set(currency, format);
  }
  return format.format((Number(value) || 0) / 1_000_000);
}

export function formatQuantityMicros(value: number) {
  const sign = value < 0 ? "-" : "";
  const absolute = Math.abs(value);
  const whole = Math.floor(absolute / 10_000);
  const fraction = String(absolute % 10_000).padStart(4, "0").replace(/0+$/, "");
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** `source_type` of the two movements of a transfer between locations. */
export const STOCK_TRANSFER_SOURCE = "stock_transfer";

/** What the inventory movement report can be filtered by. */
export const MOVEMENT_TYPE_LABELS: Record<string, string> = {
  goods_receipt: "Goods receipt",
  delivery: "Delivery",
  adjustment_in: "Adjustment in",
  adjustment_out: "Adjustment out",
  opening_balance: "Opening balance",
  [STOCK_TRANSFER_SOURCE]: "Transfer",
};

/** A movement's type in words; a transfer is stored as an adjustment out and in. */
export function movementTypeLabel(movementType: string, sourceType: string) {
  return MOVEMENT_TYPE_LABELS[sourceType === STOCK_TRANSFER_SOURCE ? sourceType : movementType] ?? movementType;
}
