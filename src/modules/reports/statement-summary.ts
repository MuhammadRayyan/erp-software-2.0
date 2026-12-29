import type { AgingBuckets } from "./party-statement-service";

/** "Sales invoice INV-1" as the customer or supplier reads it: "Invoice INV-1". */
export function transactionName(description: string) {
  const name = description.replace(/^(Sales|Customer|Purchase|Supplier) /, "");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** One currency's line in a statement's totals: a party can owe in several currencies. */
export type StatementCurrencyTotal = {
  currencyCode: string;
  debitMinor: number;
  creditMinor: number;
  /** The running balance after the currency's last row. */
  balanceMinor: number;
  /** Rows other than the brought-forward balance. */
  transactionCount: number;
};

type StatementRow = { source_type: string; currency_code: string; debit_minor: number; credit_minor: number; balanceMinor: number };

/** Statement totals per currency, in the order the currencies first appear. Amounts in different currencies are never added together. */
export function statementTotalsByCurrency(rows: StatementRow[]): StatementCurrencyTotal[] {
  const totals = new Map<string, StatementCurrencyTotal>();
  for (const row of rows) {
    const total = totals.get(row.currency_code) ?? { currencyCode: row.currency_code, debitMinor: 0, creditMinor: 0, balanceMinor: 0, transactionCount: 0 };
    total.debitMinor += row.debit_minor;
    total.creditMinor += row.credit_minor;
    total.balanceMinor = row.balanceMinor;
    if (row.source_type !== "opening_balance") total.transactionCount += 1;
    totals.set(row.currency_code, total);
  }
  return [...totals.values()];
}

/**
 * Aging for each currency on the statement. With no rows, the one aging the
 * service picks (the chosen currency, else the party's usual currency).
 */
export function statementAgings(
  totals: StatementCurrencyTotal[],
  agingFor: (currencyCode?: string) => AgingBuckets,
  chosenCurrency?: string,
): AgingBuckets[] {
  if (totals.length === 0) return [agingFor(chosenCurrency)];
  return totals.map((total) => agingFor(total.currencyCode));
}
