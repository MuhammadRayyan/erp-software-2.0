import { formatMoney } from "@/core/format";
import type { AgingBuckets } from "./party-statement-service";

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

/** The statement PDF's "Total due" lines and aging boxes, one per currency. */
export function statementPdfFigures(totals: StatementCurrencyTotal[], agings: AgingBuckets[]) {
  return {
    totalOutstanding: totals.length
      ? totals.map((total) => formatMoney(total.balanceMinor, total.currencyCode))
      : agings.map((aging) => formatMoney(0, aging.currencyCode)),
    aging: agings.map((aging) => ({
      currencyCode: aging.currencyCode,
      current: formatMoney(aging.currentMinor, aging.currencyCode),
      days30: formatMoney(aging.days30Minor, aging.currencyCode),
      days60: formatMoney(aging.days60Minor, aging.currencyCode),
      days90: formatMoney(aging.days90Minor, aging.currencyCode),
      days90Plus: formatMoney(aging.days90PlusMinor, aging.currencyCode),
      total: formatMoney(aging.totalMinor, aging.currencyCode),
    })),
  };
}

/** The name printed at the top of a statement: the trading name, else the legal name. */
export function statementCompanyName(profile: { tradingName?: string | null; legalName?: string | null }, fallback: string): string {
  return profile.tradingName || profile.legalName || fallback;
}
