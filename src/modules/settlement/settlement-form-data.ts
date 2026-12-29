import "server-only";
import { getBankAccountOptions } from "@/modules/accounting/services/account-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { getBusinessDb } from "@/core/db/business";
import { getBankMatch } from "@/modules/banking/matching-service";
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
) {
  const settings = getCurrencySettings(businessId, userId);
  const minorUnits = new Map(settings.currencies.map((currency) => [currency.code, currency.minor_unit]));
  const accounts = getBankAccountOptions(businessId, userId).map(({ id, name, currencyCode }) => ({ id, name, currencyCode: currencyCode === baseCurrency ? null : currencyCode }));
  return {
    currency: baseCurrency,
    minorUnitOf: (code: string) => minorUnits.get(code) ?? 2,
    currencies: settings.currencies
      .filter((currency) => currency.is_active || currency.code === current?.currency_code)
      .map((currency) => ({ code: currency.code, name: currency.name, minorUnit: currency.minor_unit })),
    rates: settings.rates.map((rate) => ({ id: rate.id, currencyCode: rate.currency_code, rateDate: rate.rate_date, rateToBase: rate.rate_to_base, source: rate.source, sourceReference: rate.source_reference })),
    bankAccounts: keeping(accounts, current && { id: current.bank_account_id, name: current.bank_account_name, currencyCode: null }),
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
export const settlementEditing = (businessId: string, userId: string, config: SettlementConfig, record: { id: string; document_status: string; refunded_amount_minor: number }) => ({
  id: record.id,
  posted: record.document_status === "posted",
  refundedMinor: record.refunded_amount_minor,
  /** Reconciled: date, account and amount stay (`BankMatchNote` says why). */
  heldByBank: Boolean(getBankMatch(businessId, userId, config.partyType === "customer" ? "receipt" : "supplier_payment", record.id)?.reconciliation),
  version: settlementVersion(getBusinessDb(businessId, userId).sqlite, config, record.id),
});
