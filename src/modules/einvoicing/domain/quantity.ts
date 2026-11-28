import Decimal from "decimal.js";

/**
 * Line quantities are stored in `quantity_micros` columns whose real scale is
 * 10^4 (see QUANTITY_SCALE in accounting/calculations/money.ts), despite the
 * name. This is the only conversion the e-invoice mapper may use (IBT-129).
 */
export const STORED_QUANTITY_SCALE = 10_000;

/** Exact decimal string for a stored quantity, without trailing zeros ("2", "0.0001"). */
export function storedQuantityToDecimal(quantityMicros: number): string {
  if (!Number.isSafeInteger(quantityMicros)) throw new Error("Stored quantity is not an integer.");
  return new Decimal(quantityMicros).div(STORED_QUANTITY_SCALE).toString();
}
