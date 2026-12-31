import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrency } from "@/modules/currency/currency";
import type { InvoiceSourceIds } from "@/modules/documents/invoice-part";
import { getCreditState } from "@/modules/settlement/credit-sources";
import { salesInvoiceStart, type SalesInvoiceStart } from "./invoice-start";

/**
 * "Make the invoice" on a receipt without one: money a customer paid before
 * there was an invoice. The form opens over what is unused of it, VAT included,
 * on the one job of the customer that is still open. Once it is posted, its
 * page offers the money with "Use it here".
 */
export type AdvanceInvoice = { customerId: string; currencyCode: string; amount: string; ids: InvoiceSourceIds; start: SalesInvoiceStart | null };

export function advanceInvoiceStart(businessId: string, userId: string, receiptId: string): AdvanceInvoice | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const receipt = getCreditState(sqlite, "customer", "payment", receiptId);
  if (!receipt || receipt.documentStatus !== "posted" || receipt.unallocatedMinor <= 0) return null;
  const { partyId: customerId, currencyCode } = receipt;
  const amount = minorToCurrencyInput(receipt.unallocatedMinor, getCurrency(sqlite, currencyCode, false).minor_unit);
  // Which of several jobs it is for only the person knows; the form lets him choose.
  const only = (table: string, status: string) => {
    const ids = sqlite.prepare(`SELECT id FROM ${table} WHERE customer_id = ? AND currency_code = ? AND document_status = '${status}' LIMIT 2`).pluck().all(customerId, currencyCode) as string[];
    return ids.length === 1 ? ids[0] : undefined;
  };
  const orderId = only("sales_orders", "active");
  const proformaId = orderId ? undefined : only("sales_proformas", "sent");
  const quoteId = orderId || proformaId ? undefined : only("sales_quotes", "accepted");
  const ids = { orderId, proformaId, quoteId };
  const start = orderId || proformaId || quoteId ? salesInvoiceStart(businessId, userId, ids, { mode: "amount", value: amount, amountIncludesVat: true }) : null;
  // All of it is invoiced already, or less is left than was paid: it stands on its own.
  return start?.initial.lines.length ? { customerId, currencyCode, amount, ids, start } : { customerId, currencyCode, amount, ids: {}, start: null };
}
