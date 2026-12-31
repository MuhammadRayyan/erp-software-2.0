import "server-only";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { getBusinessDb } from "@/core/db/business";
import { settlementAccounts } from "@/modules/banking/money-accounts";
import { cashInHand } from "@/modules/banking/cash-in-hand";
import { moneyEditLock } from "./settlement-edit-lock";
import { settlementVersion, type SettlementConfig } from "./settlement-service";

/** `row` first when the list has lost it: an edited document keeps what it uses, active or not. */
export const keeping = <Row extends { id: string }>(rows: Row[], row: Row | null | undefined): Row[] =>
  row && !rows.some((entry) => entry.id === row.id) ? [row, ...rows] : rows;

/** Bank accounts, currencies and rates of the receipt and payment forms. `current`: the document being edited. */
export function getSettlementFormOptions(
  businessId: string,
  userId: string,
  baseCurrency: string,
  current?: { bank_account_id: string; bank_account_name: string; currency_code: string } | null,
  /** Receipts and payments also take the owner's own money. */
  owner = false,
) {
  const settings = getCurrencySettings(businessId, userId);
  const minorUnits = new Map(settings.currencies.map((currency) => [currency.code, currency.minor_unit]));
  return {
    currency: baseCurrency,
    cash: cashInHand(businessId, userId),
    minorUnitOf: (code: string) => minorUnits.get(code) ?? 2,
    // Each of them: an open document or an account may be in one that is not on offer.
    currencies: settings.currencies.map((currency) => ({ code: currency.code, name: currency.name, minorUnit: currency.minor_unit, offered: Boolean(currency.is_active) || currency.code === current?.currency_code })),
    rates: settings.rates.map((rate) => ({ id: rate.id, currencyCode: rate.currency_code, rateDate: rate.rate_date, rateToBase: rate.rate_to_base, source: rate.source, sourceReference: rate.source_reference })),
    // Books from before may have used a ledger account that is no account of its own.
    bankAccounts: keeping(settlementAccounts(getBusinessDb(businessId, userId).sqlite, current?.bank_account_id, owner), current && { id: current.bank_account_id, name: current.bank_account_name, currencyCode: null }),
  };
}

/** The open documents, plus those the edited one settles: with its own share open again, since saving replaces it. */
export function settleableDocuments<Row extends { id: string; balanceMinor: number }>(open: Row[], settled: () => Row[], own: ReadonlyMap<string, number>): Row[] {
  if (!own.size) return open;
  const listed = new Set(open.map((row) => row.id));
  const rest = [...own.keys()].some((id) => !listed.has(id)) ? settled().filter((row) => own.has(row.id) && !listed.has(row.id)) : [];
  return [...open, ...rest].map((row) => ({ ...row, balanceMinor: row.balanceMinor + (own.get(row.id) ?? 0) }));
}

/** What a posted document already settles (a draft has settled nothing yet, but its planned documents are still listed). */
export const ownShares = (status: string, allocations: readonly { invoice_id: string; amount_minor: number }[]) =>
  new Map(allocations.map((row) => [row.invoice_id, status === "posted" ? row.amount_minor : 0]));

/** What the edit form is told about the document it edits. */
export function moneyEditing(businessId: string, userId: string, config: SettlementConfig, record: { id: string; number: string; date: string; currency_code: string; bank_account_id: string; amount_minor: number; document_status: string; refunded_amount_minor: number }) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const posted = record.document_status === "posted";
  return {
    id: record.id,
    posted,
    refundedMinor: record.refunded_amount_minor,
    /** What of it can't be changed any more, and why. */
    lock: moneyEditLock(sqlite, config.partyType === "customer" ? "receipt" : "supplier_payment", { id: record.id, number: record.number, date: record.date, documentStatus: record.document_status, currencyCode: record.currency_code }),
    version: settlementVersion(sqlite, config, record.id),
  };
}
