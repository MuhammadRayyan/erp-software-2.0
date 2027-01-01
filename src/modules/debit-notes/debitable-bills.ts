import "server-only";

import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { ownPurchaseNumber, purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { listPurchaseInvoices } from "@/modules/purchase-invoices/purchase-invoice-service";
import { listDebitableBillAmounts } from "./debit-note-service";

/** A supplier's posted invoices with something left to debit, as the note's form offers them. `note`: the one being edited, and its invoice, which stays offered. */
export function getDebitableBills(businessId: string, userId: string, supplierId: string, note: { id?: string; invoiceId?: string } = {}) {
  assertMutationPermission(businessId, userId, "purchases", "view");
  if (!supplierId) return [];
  const debitable = listDebitableBillAmounts(businessId, userId, note.id, supplierId);
  // Paid bills can be debited too: the part above the open balance becomes supplier credit.
  return listPurchaseInvoices(businessId, userId, { status: "document:posted", supplierId })
    .filter((invoice) => invoice.document_status === "posted" && ((debitable.get(invoice.id) ?? 0) > 0 || invoice.id === note.invoiceId))
    .map((invoice) => {
      const numbers = { supplierInvoiceNumber: invoice.supplier_invoice_number, internalNumber: invoice.internal_number };
      return {
        id: invoice.id, invoiceNumber: purchaseDocumentName(numbers), otherNumber: ownPurchaseNumber(numbers), partyId: invoice.supplier_id, balanceMinor: debitable.get(invoice.id) ?? 0,
        currencyCode: invoice.currency_code, minorUnit: invoice.currency_minor_unit ?? 2,
        exchangeRateToBase: String(invoice.exchange_rate_to_base ?? "1"), exchangeRateDate: invoice.exchange_rate_date ?? "", exchangeRateSource: invoice.exchange_rate_source ?? "Base",
      };
    });
}
