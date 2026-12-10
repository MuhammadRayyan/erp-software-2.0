import type Database from "better-sqlite3";

/**
 * Inside the purchase invoice's create transaction: the uploaded bill it was
 * read from becomes its source document. A bill feeds one invoice only.
 */
export function linkBillScanInTransaction(sqlite: Database.Database, scanId: string, purchaseInvoiceId: string) {
  const scan = sqlite.prepare("SELECT status, purchase_invoice_id FROM bill_scans WHERE id = ?").get(scanId) as
    | { status: string; purchase_invoice_id: string | null }
    | undefined;
  if (!scan) throw new Error("The uploaded bill was not found. Upload it again.");
  if (scan.purchase_invoice_id) throw new Error("This uploaded bill is already used by another purchase invoice.");
  sqlite
    .prepare("UPDATE bill_scans SET status = 'used', purchase_invoice_id = ?, updated_at = ? WHERE id = ?")
    .run(purchaseInvoiceId, new Date().toISOString(), scanId);
}
