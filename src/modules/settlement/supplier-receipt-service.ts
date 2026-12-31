import "server-only";

import { addMinor } from "@/modules/accounting/calculations/money";
import { listAccounts } from "@/modules/accounting/services/account-service";
import { accountFits, accountsForUse } from "@/modules/accounting/services/account-use-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { getBusinessDb } from "@/core/db/business";
import { moneyText } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { hasActionPermission } from "@/core/permissions/permissions";
import { saveBankTransaction } from "@/modules/banking/bank-transaction-service";
import type { MatchSourceType } from "@/modules/banking/matching-types";
import { minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { getCurrency } from "@/modules/currency/currency";
import { postAmountOffBill } from "@/modules/documents/engine/refund-or-cancel";
import { getCreditState } from "./credit-sources";
import type { SupplierMoneyInput } from "./party-credit-input";
import { createRefund } from "./refund-service";

/**
 * Money from a supplier, whatever the amount. What he owes comes first; for
 * the rest the person says what it is for: a paid invoice of his that got
 * lower (its debit note is made with it), or something else, which is other
 * income on the account he chooses. One transaction, so nothing is left half
 * done.
 */

export type SupplierMoneyOptions = {
  /** His invoices that are paid in full, the newest first. */
  invoices: { id: string; number: string; date: string; leftMinor: number }[];
  accounts: { id: string; name: string }[];
};

export function getSupplierMoneyOptions(businessId: string, userId: string, supplierId: string, currencyCode: string): SupplierMoneyOptions {
  assertMutationPermission(businessId, userId, "purchases", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const invoices = sqlite.prepare(`
    SELECT id, number, date, total - noted AS leftMinor FROM (
      SELECT i.id, COALESCE(NULLIF(i.supplier_invoice_number, ''), i.internal_number) AS number, i.invoice_date AS date, i.total_minor AS total, i.rowid AS place,
        COALESCE((SELECT SUM(n.total_minor) FROM debit_notes n WHERE n.purchase_invoice_id = i.id AND n.document_status = 'posted'), 0) AS noted,
        COALESCE((SELECT SUM(COALESCE(a.foreign_amount_allocated, a.amount_minor)) FROM supplier_payment_allocations a INNER JOIN supplier_payments p ON p.id = a.payment_id AND p.document_status = 'posted' WHERE a.purchase_invoice_id = i.id), 0)
          + COALESCE((SELECT SUM(a.amount_minor) FROM debit_note_allocations a INNER JOIN debit_notes n ON n.id = a.debit_note_id AND n.document_status = 'posted' WHERE a.purchase_invoice_id = i.id), 0) AS settled
      FROM purchase_invoices i WHERE i.supplier_id = ? AND i.currency_code = ? AND i.document_status = 'posted'
    ) WHERE settled >= total AND total > noted ORDER BY date DESC, place DESC LIMIT 200
  `).all(supplierId, currencyCode) as SupplierMoneyOptions["invoices"];
  if (!hasActionPermission(businessId, userId, "banking", "post")) return { invoices, accounts: [] };
  const forUse = accountsForUse(sqlite);
  const accounts = listAccounts(businessId, userId).filter((account) => account.isActive && accountFits("bank_transaction", forUse.get(account.id)!));
  return {
    invoices,
    accounts: accounts.toSorted((a, b) => Number(b.type === "income") - Number(a.type === "income")).map(({ id, name }) => ({ id, name })),
  };
}

export function recordMoneyFromSupplier(businessId: string, userId: string, input: SupplierMoneyInput): { path: string; documentStatus: string; /** Two receipts were made of it: what each is over. */ parts?: string[]; records: { sourceType: MatchSourceType; sourceId: string }[] } {
  assertMutationPermission(businessId, userId, "purchases", "create");
  const { sqlite } = getBusinessDb(businessId, userId);
  const { rest, statementLineId: _line, ...header } = input;
  void _line;
  return sqlite.transaction(() => {
    const supplier = sqlite.prepare("SELECT name, (SELECT code FROM currencies WHERE is_base = 1) AS base FROM suppliers WHERE id = ?").get(input.partyId) as { name: string; base: string } | undefined;
    if (!supplier) throw new Error("Choose a supplier.");
    const currencyCode = input.currencyCode || supplier.base;
    const minorUnit = getCurrency(sqlite, currencyCode, false).minor_unit;
    const owedMinor = addMinor(input.lines.map((line) => parseCurrencyAmountToMinor(line.amount, minorUnit)));
    const restMinor = parseCurrencyAmountToMinor(input.amount, minorUnit) - owedMinor;
    if (restMinor <= 0) throw new Error("The amount must be more than what the supplier owes you.");
    const amount = minorToCurrencyInput(restMinor, minorUnit);
    if (rest.for === "invoice") {
      const noteId = postAmountOffBill(businessId, userId, sqlite, rest.documentId, amount);
      const note = getCreditState(sqlite, "supplier", "note", noteId)!;
      if (note.partyId !== input.partyId) throw new Error("Choose a purchase invoice of this supplier.");
      // Something was closed on it without money, which is nobody's credit.
      if (note.unallocatedMinor !== restMinor) throw new Error(`Only ${moneyText(note.unallocatedMinor, currencyCode, minorUnit)} can come back on that invoice. Choose another.`);
      const refund = createRefund(businessId, userId, "supplier", { ...header, currencyCode, lines: [...input.lines, { sourceKind: "note", sourceId: noteId, amount }] });
      return { path: `purchases/refunds/${refund.id}`, documentStatus: refund.documentStatus, records: [{ sourceType: "supplier_refund" as const, sourceId: refund.id }] };
    }
    const bank = sqlite.prepare("SELECT id, currency_code AS currencyCode FROM bank_accounts WHERE ledger_account_id = ? AND is_active = 1 LIMIT 1").get(input.bankAccountId) as { id: string; currencyCode: string } | undefined;
    if (!bank) throw new Error("Choose a bank or cash account.");
    if (bank.currencyCode !== currencyCode) throw new Error(`Choose an account in ${currencyCode}, or record it under Other income.`);
    const taxCode = getActiveTaxCodes(businessId, userId).find((code) => code.vatCategory === "out_of_scope");
    if (!taxCode) throw new Error("Switch on a tax code without VAT in Settings, Tax first.");
    const transactionId = saveBankTransaction(businessId, userId, {
      type: "money_in", bankAccountId: bank.id, date: input.date, contactName: supplier.name, reference: input.reference, description: input.description || `Received from ${supplier.name}`,
      exchangeRateToBase: input.exchangeRateToBase, exchangeRateDate: input.exchangeRateDate, exchangeRateSource: input.exchangeRateSource,
      lines: [{ accountId: rest.accountId, taxCodeId: taxCode.id, amount }],
    }, "post");
    const other = { sourceType: "bank_transaction" as const, sourceId: transactionId };
    if (!input.lines.length) return { path: `banking/transactions/${transactionId}`, documentStatus: "posted", records: [other] };
    const refund = createRefund(businessId, userId, "supplier", { ...header, currencyCode, amount: minorToCurrencyInput(owedMinor, minorUnit), lines: input.lines });
    return { path: `purchases/refunds/${refund.id}`, documentStatus: refund.documentStatus, parts: [owedMinor, restMinor].map((minor) => moneyText(minor, currencyCode, minorUnit)), records: [{ sourceType: "supplier_refund" as const, sourceId: refund.id }, other] };
  }).immediate();
}
