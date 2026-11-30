/**
 * BTAE-02 transaction type flags: eight 0/1 positions in the order of the
 * PINT AE code list (transactiontype.gc), stored on sales documents as JSON in
 * `einvoice_transaction_flags_json`.
 */
export const TRANSACTION_FLAG_KEYS = [
  "freeTradeZone",
  "deemedSupply",
  "marginScheme",
  "summaryInvoice",
  "continuousSupply",
  "agentBilling",
  "eCommerce",
  "export",
] as const;
export type TransactionFlagKey = (typeof TRANSACTION_FLAG_KEYS)[number];
export type TransactionFlags = Record<TransactionFlagKey, boolean>;

export const STANDARD_TRANSACTION = "00000000";

export function parseTransactionFlags(json: string | null | undefined): TransactionFlags {
  let parsed: Partial<Record<string, unknown>> = {};
  try {
    parsed = json ? (JSON.parse(json) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }
  return Object.fromEntries(TRANSACTION_FLAG_KEYS.map((key) => [key, parsed[key] === true])) as TransactionFlags;
}

/** "00000000" for a standard transaction; "10000000" for a free-zone supply, and so on. */
export function transactionFlagString(flags: TransactionFlags): string {
  return TRANSACTION_FLAG_KEYS.map((key) => (flags[key] ? "1" : "0")).join("");
}
