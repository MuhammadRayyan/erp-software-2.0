import "server-only";
import { moneyEditLock } from "./settlement-edit-lock";
import { getBusinessDb } from "@/core/db/business";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { listCustomers } from "@/modules/customers/customer-service";
import { listActiveSuppliers } from "@/modules/suppliers/supplier-service";
import { getCreditState, listOpenCredits, type PartySide } from "./credit-sources";
import { refundVersion, type RefundRecord } from "./refund-service";
import { getSettlementFormOptions, keeping } from "./settlement-form-data";

/**
 * Everything a refund form chooses from: bank accounts and rates as the receipt
 * form has them, the parties, and what each of them has left on every receipt,
 * payment and note. Whoever is inactive is listed while they have credit left:
 * paying it back is often the last thing done. `record` when one is edited: its own lines count as left
 * again, since saving replaces them.
 */
export function getRefundFormData(businessId: string, userId: string, side: PartySide, baseCurrency: string, record?: RefundRecord) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const refund = record?.refund;
  const { minorUnitOf, ...options } = getSettlementFormOptions(businessId, userId, baseCurrency, refund);
  const own = new Map((record?.lines ?? []).map((line) => [line.sourceId, line]));
  const open = listOpenCredits(sqlite, side);
  const listed = new Set(open.map((credit) => credit.sourceId));
  // The credits of the edited refund that it used up, or that have gone since it was drafted.
  const rest = [...own.values()].filter((line) => !listed.has(line.sourceId)).flatMap((line) => getCreditState(sqlite, side, line.kind, line.sourceId) ?? []);
  const parties = side === "customer" ? listCustomers(businessId, userId) : listActiveSuppliers(businessId, userId);
  const known = new Set(parties.map((party) => party.id));
  const inactive = sqlite.prepare(`SELECT id, name FROM ${side === "customer" ? "customers" : "suppliers"} WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name`)
    .all(JSON.stringify([...new Set(open.map((credit) => credit.partyId))].filter((id) => !known.has(id)))) as { id: string; name: string }[];
  return {
    ...options,
    minorUnitOf,
    editing: refund && { id: refund.id, posted: refund.document_status === "posted", lock: moneyEditLock(sqlite, `${side}_refund`, { id: refund.id, number: refund.refund_number, date: refund.date, documentStatus: refund.document_status, currencyCode: refund.currency_code }), version: refundVersion(sqlite, side, refund.id) },
    parties: keeping([...parties, ...inactive].map(({ id, name }) => ({ id, name })), refund && { id: refund.party_id, name: refund.party_name }),
    credits: [...rest, ...open].map((credit) => ({
      kind: credit.kind,
      sourceId: credit.sourceId,
      partyId: credit.partyId,
      number: credit.number,
      date: credit.date,
      totalMinor: credit.totalMinor,
      leftMinor: (credit.documentStatus === "posted" ? credit.unallocatedMinor : 0) + (refund?.document_status === "posted" ? own.get(credit.sourceId)?.amountMinor ?? 0 : 0),
      currencyCode: credit.currencyCode,
      minorUnit: minorUnitOf(credit.currencyCode),
    })),
  };
}

/** A refund as the form's starting values. */
export function refundToInput({ refund, lines }: RefundRecord, minorUnit: number) {
  return {
    partyId: refund.party_id,
    date: refund.date,
    bankAccountId: refund.bank_account_id,
    amount: minorToCurrencyInput(refund.amount_minor, minorUnit),
    currencyCode: refund.currency_code,
    exchangeRateToBase: refund.exchange_rate_to_base,
    exchangeRateDate: refund.exchange_rate_date,
    exchangeRateSource: refund.exchange_rate_source as "Base" | "Manual" | "CBUAE" | "Typed",
    reference: refund.reference ?? "",
    description: refund.description ?? "",
    lines: lines.map((line) => ({ sourceKind: line.kind, sourceId: line.sourceId, amount: minorToCurrencyInput(line.amountMinor, minorUnit) })),
  };
}
