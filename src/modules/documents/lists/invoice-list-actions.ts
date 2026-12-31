"use server";

import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/lib/action-result";
import { isDraftNumber } from "@/lib/document-name";
import { invoiceListParsers } from "@/lib/list-query-params";
import { purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { listPurchaseInvoices } from "@/modules/purchase-invoices/purchase-invoice-service";
import { listInvoices } from "@/modules/sales-invoices/invoice-service";

/** Every invoice or purchase invoice the list's filters match, in its order, with what its CSV shows (the page itself holds one page). */
export async function exportInvoiceListAction(businessId: string, party: "customer" | "supplier", state: unknown) {
  try {
    const { user } = await requirePermission(businessId, party === "customer" ? "sales" : "purchases", "export");
    const filters = Object.fromEntries(Object.entries((state ?? {}) as object).filter(([key, value]) =>
      (Object.hasOwn(invoiceListParsers, key) || key === "supplierId") && key !== "page" && key !== "pageSize" && typeof value === "string"));
    if (party === "customer") {
      return { rows: listInvoices(businessId, user.id, filters).map((row) => ({ ...row, number: row.invoiceNumber, partyName: row.customerName, date: row.invoiceDate })) };
    }
    return {
      rows: listPurchaseInvoices(businessId, user.id, filters).map((row) => ({
        number: purchaseDocumentName({ supplierInvoiceNumber: row.supplier_invoice_number, internalNumber: row.internal_number }), partyName: row.supplier_name,
        reference: isDraftNumber(row.internal_number) ? "" : row.internal_number, orderNumber: row.order_number, date: row.invoice_date, dueDate: row.due_date,
        totalMinor: row.total_minor, balanceMinor: row.balanceMinor, currencyCode: row.currency_code, currencyMinorUnit: row.currency_minor_unit,
        documentStatus: row.document_status, paymentStatus: row.paymentStatus,
      })),
    };
  } catch (error) {
    return { error: actionErrorMessage(error, "The list couldn't be exported. Try again.") };
  }
}
