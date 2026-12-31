import { isDraftNumber, shownNumber, shownNumberSql } from "@/lib/document-name";

type PurchaseName = { supplierInvoiceNumber?: string | null; internalNumber: string };

/**
 * What a purchase invoice is called everywhere: the supplier's own number, and
 * ours when he gave none ("Draft" until it is posted). Pure, for pages, papers
 * and reports. The ledger, the VAT return and the audit file keep ours.
 */
export const purchaseDocumentName = (invoice: PurchaseName) => invoice.supplierInvoiceNumber?.trim() || shownNumber(invoice.internalNumber);

/** Our number, to write small beside his; null when it is the name already or not given yet. */
export const ownPurchaseNumber = (invoice: PurchaseName) =>
  (isDraftNumber(invoice.internalNumber) || purchaseDocumentName(invoice) === invoice.internalNumber ? null : invoice.internalNumber);

/** The same name in SQL; `alias` is the purchase_invoices table of the query. */
export const purchaseDocumentNameSql = (alias: string) =>
  `COALESCE(NULLIF(TRIM(${alias}.supplier_invoice_number), ''), ${shownNumberSql(`${alias}.internal_number`)})`;
