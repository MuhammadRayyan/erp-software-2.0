/**
 * What a purchase invoice is called where the supplier's number is needed: his
 * own number, and ours when he gave none. Pure, for pages, papers and reports.
 */
export const purchaseDocumentName = (invoice: { supplierInvoiceNumber?: string | null; internalNumber: string }) =>
  invoice.supplierInvoiceNumber?.trim() || invoice.internalNumber;

/** Our number, to write small beside his; null when it is the name already. */
export const ownPurchaseNumber = (invoice: { supplierInvoiceNumber?: string | null; internalNumber: string }) =>
  (purchaseDocumentName(invoice) === invoice.internalNumber ? null : invoice.internalNumber);

/** The same name in SQL; `alias` is the purchase_invoices table of the query. */
export const purchaseDocumentNameSql = (alias: string) => `COALESCE(NULLIF(TRIM(${alias}.supplier_invoice_number), ''), ${alias}.internal_number)`;
