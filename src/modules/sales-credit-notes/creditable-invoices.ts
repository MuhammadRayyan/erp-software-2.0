import "server-only";

import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { listInvoices } from "@/modules/sales-invoices/invoice-service";
import { listCreditableInvoiceAmounts } from "./credit-note-service";

/** A customer's posted invoices with something left to credit, as the note's form offers them. `note`: the one being edited, and its invoice, which stays offered. */
export function getCreditableInvoices(businessId: string, userId: string, customerId: string, note: { id?: string; invoiceId?: string } = {}) {
  assertMutationPermission(businessId, userId, "sales", "view");
  if (!customerId) return [];
  const minorUnits = new Map(getCurrencySettings(businessId, userId).currencies.map((currency) => [currency.code, currency.minor_unit]));
  const creditable = listCreditableInvoiceAmounts(businessId, userId, note.id, customerId);
  // Paid invoices can be credited too: the part above the open balance becomes customer credit.
  return listInvoices(businessId, userId, { status: "document:posted", customerId })
    .filter((invoice) => invoice.documentStatus === "posted" && ((creditable.get(invoice.id) ?? 0) > 0 || invoice.id === note.invoiceId))
    .map(({ id, invoiceNumber, customerId, currencyCode, exchangeRateToBase, exchangeRateDate, exchangeRateSource }) => ({
      id, invoiceNumber, partyId: customerId, balanceMinor: creditable.get(id) ?? 0, currencyCode, minorUnit: minorUnits.get(currencyCode) ?? 2, exchangeRateToBase, exchangeRateDate, exchangeRateSource,
    }));
}
