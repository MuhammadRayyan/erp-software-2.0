import type Database from "better-sqlite3";

export type NumberKind =
  | "invoice"
  | "invoiceDraft"
  | "creditNoteDraft"
  | "receipt"
  | "creditNote"
  | "purchaseOrder"
  | "purchaseInvoice"
  | "supplierPayment"
  | "salesQuote"
  | "salesOrder"
  | "purchaseQuote"
  | "debitNote"
  | "project"
  | "goodsReceipt"
  | "deliveryNote"
  | "stockAdjustment"
  | "bankTransaction"
  | "bankTransfer"
  | "journal"
  | "payslip"
  | "pdc";

const columns: Record<NumberKind, { prefix: string; next: string; padding?: string }> = {
  invoice: { prefix: "invoice_prefix", next: "invoice_next_number", padding: "invoice_padding" },
  invoiceDraft: { prefix: "invoice_draft_prefix", next: "invoice_draft_next_number", padding: "invoice_draft_padding" },
  creditNoteDraft: { prefix: "credit_note_draft_prefix", next: "credit_note_draft_next_number", padding: "credit_note_draft_padding" },
  receipt: { prefix: "receipt_prefix", next: "receipt_next_number", padding: "receipt_padding" },
  creditNote: { prefix: "credit_note_prefix", next: "credit_note_next_number", padding: "credit_note_padding" },
  purchaseOrder: { prefix: "purchase_order_prefix", next: "purchase_order_next_number", padding: "purchase_order_padding" },
  purchaseInvoice: { prefix: "purchase_invoice_prefix", next: "purchase_invoice_next_number", padding: "purchase_invoice_padding" },
  supplierPayment: { prefix: "supplier_payment_prefix", next: "supplier_payment_next_number", padding: "supplier_payment_padding" },
  salesQuote: { prefix: "sales_quote_prefix", next: "sales_quote_next_number", padding: "sales_quote_padding" },
  salesOrder: { prefix: "sales_order_prefix", next: "sales_order_next_number", padding: "sales_order_padding" },
  purchaseQuote: { prefix: "purchase_quote_prefix", next: "purchase_quote_next_number", padding: "purchase_quote_padding" },
  debitNote: { prefix: "debit_note_prefix", next: "debit_note_next_number", padding: "debit_note_padding" },
  project: { prefix: "project_prefix", next: "project_next_number", padding: "project_padding" },
  goodsReceipt: { prefix: "goods_receipt_prefix", next: "goods_receipt_next_number", padding: "goods_receipt_padding" },
  deliveryNote: { prefix: "delivery_note_prefix", next: "delivery_note_next_number", padding: "delivery_note_padding" },
  stockAdjustment: { prefix: "stock_adjustment_prefix", next: "stock_adjustment_next_number", padding: "stock_adjustment_padding" },
  bankTransaction: { prefix: "bank_transaction_prefix", next: "bank_transaction_next_number", padding: "bank_transaction_padding" },
  bankTransfer: { prefix: "bank_transfer_prefix", next: "bank_transfer_next_number", padding: "bank_transfer_padding" },
  journal: { prefix: "journal_prefix", next: "journal_next_number", padding: "journal_padding" },
  payslip: { prefix: "payslip_prefix", next: "payslip_next_number", padding: "payslip_padding" },
  pdc: { prefix: "pdc_prefix", next: "pdc_next_number", padding: "pdc_padding" },
};

export function allocateNumber(sqlite: Database.Database, kind: NumberKind) {
  const allocate = () => {
    const config = columns[kind];
    const now = new Date().toISOString();

    // Atomically touch the settings row first to immediately upgrade transaction to an exclusive write lock.
    // This guarantees no concurrent transaction can read or allocate the same sequence number.
    sqlite
      .prepare("UPDATE business_accounting_settings SET updated_at = ? WHERE id = 'default'")
      .run(now);

    const row = sqlite
      .prepare(
        `SELECT ${config.prefix} AS prefix, ${config.next} AS next_number${
          config.padding ? `, ${config.padding} AS padding` : ""
        } FROM business_accounting_settings WHERE id = 'default'`,
      )
      .get() as { prefix: string; next_number: number; padding?: number } | undefined;
    if (!row) throw new Error("Accounting numbering is not configured for this business.");

    const padding = row.padding ?? 5;
    const uniqueness = {
      invoice: { table: "sales_invoices", column: "invoice_number" },
      invoiceDraft: { table: "sales_invoices", column: "invoice_number" },
      creditNoteDraft: { table: "sales_credit_notes", column: "credit_note_number" },
      receipt: { table: "receipts", column: "receipt_number" },
      creditNote: { table: "sales_credit_notes", column: "credit_note_number" },
      purchaseOrder: { table: "purchase_orders", column: "order_number" },
      purchaseInvoice: { table: "purchase_invoices", column: "internal_number" },
      supplierPayment: { table: "supplier_payments", column: "payment_number" },
      salesQuote: { table: "sales_quotes", column: "quote_number" },
      salesOrder: { table: "sales_orders", column: "order_number" },
      purchaseQuote: { table: "purchase_quotes", column: "quote_number" },
      debitNote: { table: "debit_notes", column: "debit_note_number" },
      project: { table: "projects", column: "code" },
      goodsReceipt: { table: "goods_receipts", column: "receipt_number" },
      deliveryNote: { table: "delivery_notes", column: "delivery_number" },
      stockAdjustment: { table: "stock_adjustments", column: "adjustment_number" },
      bankTransaction: { table: "bank_transactions", column: "transaction_number" },
      bankTransfer: { table: "bank_transfers", column: "transfer_number" },
      journal: { table: "journal_entries", column: "entry_number" },
      payslip: { table: "payslips", column: "payslip_number" },
      pdc: { table: "post_dated_cheques", column: "pdc_number" },
    }[kind];
    let nextNumber = row.next_number;
    let number = `${row.prefix}${String(nextNumber).padStart(padding, "0")}`;
    // Draft references must also differ from those kept on already-posted documents.
    const taken = kind === "invoiceDraft" || kind === "creditNoteDraft"
      ? `SELECT 1 FROM ${uniqueness.table} WHERE ${uniqueness.column} = ? OR draft_number = ? LIMIT 1`
      : `SELECT 1 FROM ${uniqueness.table} WHERE ${uniqueness.column} = ? LIMIT 1`;
    const isTaken = (candidate: string) => kind === "invoiceDraft" || kind === "creditNoteDraft"
      ? sqlite.prepare(taken).get(candidate, candidate)
      : sqlite.prepare(taken).get(candidate);
    while (isTaken(number)) {
      nextNumber += 1;
      number = `${row.prefix}${String(nextNumber).padStart(padding, "0")}`;
    }
    sqlite
      .prepare(
        `UPDATE business_accounting_settings SET ${config.next} = ?, updated_at = ? WHERE id = 'default'`,
      )
      .run(nextNumber + 1, new Date().toISOString());
    return number;
  };

  if (sqlite.inTransaction) {
    return allocate();
  }
  return sqlite.transaction(allocate)();
}


/**
 * Highest numeric suffix among issued (fiscal) numbers that use `prefix`.
 * The next number of a fiscal series may not be set at or below it (D1).
 */
export function highestIssuedNumber(sqlite: Database.Database, kind: "invoice" | "creditNote", prefix: string) {
  const { table, column } = kind === "invoice"
    ? { table: "sales_invoices", column: "invoice_number" }
    : { table: "sales_credit_notes", column: "credit_note_number" };
  const rows = sqlite.prepare(`
    SELECT ${column} AS number FROM ${table}
    WHERE substr(${column}, 1, ?) = ? AND (draft_number IS NULL OR draft_number <> ${column})
  `).all(prefix.length, prefix) as { number: string }[];
  let highest = 0;
  for (const row of rows) {
    const suffix = row.number.slice(prefix.length);
    if (/^\d+$/.test(suffix)) highest = Math.max(highest, Number(suffix));
  }
  return highest;
}

/** True while a document still carries its draft reference (no fiscal number yet). */
export function hasDraftReference(document: { draftNumber?: string | null; number: string }) {
  return Boolean(document.draftNumber) && document.draftNumber === document.number;
}
