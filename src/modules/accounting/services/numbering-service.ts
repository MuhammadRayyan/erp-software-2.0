import type Database from "better-sqlite3";

export type NumberKind =
  | "invoice"
  | "invoiceDraft"
  | "creditNoteDraft"
  | "purchaseInvoiceDraft"
  | "debitNoteDraft"
  | "receiptDraft"
  | "supplierPaymentDraft"
  | "salesQuoteDraft"
  | "salesOrderDraft"
  | "purchaseQuoteDraft"
  | "purchaseOrderDraft"
  | "salesProformaDraft"
  | "purchaseProformaDraft"
  | "salesProforma"
  | "purchaseProforma"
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
  | "manualJournal"
  | "payslip"
  | "employee"
  | "employeeAdvance"
  | "salaryPayment"
  | "pdc";

const columns: Record<NumberKind, { prefix: string; next: string; padding?: string }> = {
  invoice: { prefix: "invoice_prefix", next: "invoice_next_number", padding: "invoice_padding" },
  invoiceDraft: { prefix: "invoice_draft_prefix", next: "invoice_draft_next_number", padding: "invoice_draft_padding" },
  creditNoteDraft: { prefix: "credit_note_draft_prefix", next: "credit_note_draft_next_number", padding: "credit_note_draft_padding" },
  purchaseInvoiceDraft: { prefix: "purchase_invoice_draft_prefix", next: "purchase_invoice_draft_next_number", padding: "purchase_invoice_draft_padding" },
  debitNoteDraft: { prefix: "debit_note_draft_prefix", next: "debit_note_draft_next_number", padding: "debit_note_draft_padding" },
  receiptDraft: { prefix: "receipt_draft_prefix", next: "receipt_draft_next_number", padding: "receipt_draft_padding" },
  supplierPaymentDraft: { prefix: "supplier_payment_draft_prefix", next: "supplier_payment_draft_next_number", padding: "supplier_payment_draft_padding" },
  salesQuoteDraft: { prefix: "sales_quote_draft_prefix", next: "sales_quote_draft_next_number", padding: "sales_quote_draft_padding" },
  salesOrderDraft: { prefix: "sales_order_draft_prefix", next: "sales_order_draft_next_number", padding: "sales_order_draft_padding" },
  purchaseQuoteDraft: { prefix: "purchase_quote_draft_prefix", next: "purchase_quote_draft_next_number", padding: "purchase_quote_draft_padding" },
  purchaseOrderDraft: { prefix: "purchase_order_draft_prefix", next: "purchase_order_draft_next_number", padding: "purchase_order_draft_padding" },
  salesProformaDraft: { prefix: "sales_proforma_draft_prefix", next: "sales_proforma_draft_next_number", padding: "sales_proforma_draft_padding" },
  purchaseProformaDraft: { prefix: "purchase_proforma_draft_prefix", next: "purchase_proforma_draft_next_number", padding: "purchase_proforma_draft_padding" },
  salesProforma: { prefix: "sales_proforma_prefix", next: "sales_proforma_next_number", padding: "sales_proforma_padding" },
  purchaseProforma: { prefix: "purchase_proforma_prefix", next: "purchase_proforma_next_number", padding: "purchase_proforma_padding" },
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
  manualJournal: { prefix: "manual_journal_prefix", next: "manual_journal_next_number", padding: "manual_journal_padding" },
  journal: { prefix: "journal_prefix", next: "journal_next_number", padding: "journal_padding" },
  payslip: { prefix: "payslip_prefix", next: "payslip_next_number", padding: "payslip_padding" },
  employee: { prefix: "employee_prefix", next: "employee_next_number", padding: "employee_padding" },
  employeeAdvance: { prefix: "employee_advance_prefix", next: "employee_advance_next_number", padding: "employee_advance_padding" },
  salaryPayment: { prefix: "salary_payment_prefix", next: "salary_payment_next_number", padding: "salary_payment_padding" },
  pdc: { prefix: "pdc_prefix", next: "pdc_next_number", padding: "pdc_padding" },
};

const LEDGER_ENTRY_NUMBERS = {
  table: "(SELECT entry_number AS number FROM journal_entries UNION ALL SELECT journal_number FROM manual_journals)",
  column: "number",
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
      purchaseInvoiceDraft: { table: "purchase_invoices", column: "internal_number" },
      debitNoteDraft: { table: "debit_notes", column: "debit_note_number" },
      receiptDraft: { table: "receipts", column: "receipt_number" },
      supplierPaymentDraft: { table: "supplier_payments", column: "payment_number" },
      salesQuoteDraft: { table: "sales_quotes", column: "quote_number" },
      salesOrderDraft: { table: "sales_orders", column: "order_number" },
      purchaseQuoteDraft: { table: "purchase_quotes", column: "quote_number" },
      purchaseOrderDraft: { table: "purchase_orders", column: "order_number" },
      salesProformaDraft: { table: "sales_proformas", column: "proforma_number" },
      purchaseProformaDraft: { table: "purchase_proformas", column: "proforma_number" },
      salesProforma: { table: "sales_proformas", column: "proforma_number" },
      purchaseProforma: { table: "purchase_proformas", column: "proforma_number" },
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
      // One number space: a journal entry made by hand posts to the ledger under its own number.
      journal: LEDGER_ENTRY_NUMBERS,
      manualJournal: LEDGER_ENTRY_NUMBERS,
      payslip: { table: "payslips", column: "payslip_number" },
      employee: { table: "employees", column: "code" },
      employeeAdvance: { table: "employee_advances", column: "advance_number" },
      salaryPayment: { table: "salary_payments", column: "payment_number" },
      pdc: { table: "post_dated_cheques", column: "pdc_number" },
    }[kind];
    let nextNumber = row.next_number;
    let number = `${row.prefix}${String(nextNumber).padStart(padding, "0")}`;
    // Draft references must also differ from those kept on already-posted documents.
    const isDraftKind = kind.endsWith("Draft");
    const taken = isDraftKind
      ? `SELECT 1 FROM ${uniqueness.table} WHERE ${uniqueness.column} = ? OR draft_number = ? LIMIT 1`
      // An Employee ID is typed by hand too, where its case does not matter.
      : `SELECT 1 FROM ${uniqueness.table} WHERE ${uniqueness.column} = ?${kind === "employee" ? " COLLATE NOCASE" : ""} LIMIT 1`;
    // Refunds, and drafts of other money, take their numbers from the series of receipts and payments as well.
    const beside = [
      ...(kind === "receiptDraft" || kind === "supplierPaymentDraft" ? ["SELECT 1 FROM bank_transactions WHERE transaction_number = ?"] : []),
      ...(kind === "receipt" || kind === "receiptDraft" ? ["SELECT 1 FROM supplier_refunds WHERE refund_number = ?"] : []),
      ...(kind === "supplierPayment" || kind === "supplierPaymentDraft" ? ["SELECT 1 FROM customer_refunds WHERE refund_number = ?"] : []),
    ].map((query) => sqlite.prepare(query));
    const isTaken = (candidate: string) =>
      (isDraftKind ? sqlite.prepare(taken).get(candidate, candidate) : sqlite.prepare(taken).get(candidate)) ?? beside.find((query) => query.get(candidate));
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
 * Documents whose number is allocated at posting (D1) or, for quotes and
 * orders, when issued, with the draft series they carry before that. Their
 * next number may not be set at or below an issued number.
 */
export const POSTING_NUMBERED = {
  invoice: { draftKind: "invoiceDraft", table: "sales_invoices", column: "invoice_number", label: "invoice" },
  creditNote: { draftKind: "creditNoteDraft", table: "sales_credit_notes", column: "credit_note_number", label: "credit note" },
  purchaseInvoice: { draftKind: "purchaseInvoiceDraft", table: "purchase_invoices", column: "internal_number", label: "purchase invoice" },
  debitNote: { draftKind: "debitNoteDraft", table: "debit_notes", column: "debit_note_number", label: "debit note" },
  receipt: { draftKind: "receiptDraft", table: "receipts", column: "receipt_number", label: "receipt" },
  supplierPayment: { draftKind: "supplierPaymentDraft", table: "supplier_payments", column: "payment_number", label: "payment" },
  salesQuote: { draftKind: "salesQuoteDraft", table: "sales_quotes", column: "quote_number", label: "sales quote" },
  salesOrder: { draftKind: "salesOrderDraft", table: "sales_orders", column: "order_number", label: "sales order" },
  purchaseQuote: { draftKind: "purchaseQuoteDraft", table: "purchase_quotes", column: "quote_number", label: "purchase quote" },
  purchaseOrder: { draftKind: "purchaseOrderDraft", table: "purchase_orders", column: "order_number", label: "purchase order" },
  salesProforma: { draftKind: "salesProformaDraft", table: "sales_proformas", column: "proforma_number", label: "pro forma invoice" },
  purchaseProforma: { draftKind: "purchaseProformaDraft", table: "purchase_proformas", column: "proforma_number", label: "supplier pro forma" },
} as const satisfies Record<string, { draftKind: NumberKind; table: string; column: string; label: string }>;
export type PostingNumberedKind = keyof typeof POSTING_NUMBERED;

/** Number for a document being saved: the fiscal number when it posts now, a draft reference otherwise. */
export function allocateDocumentNumber(sqlite: Database.Database, kind: PostingNumberedKind, postsNow: boolean) {
  return allocateNumber(sqlite, postsNow ? kind : POSTING_NUMBERED[kind].draftKind);
}

/**
 * At posting: replaces a draft reference with the next fiscal number and keeps
 * the draft reference in draft_number. Returns the document's number.
 */
export function assignFiscalNumberAtPosting(sqlite: Database.Database, kind: PostingNumberedKind, documentId: string) {
  const { table, column } = POSTING_NUMBERED[kind];
  const row = sqlite.prepare(`SELECT ${column} AS number, draft_number FROM ${table} WHERE id = ?`).get(documentId) as { number: string; draft_number: string | null } | undefined;
  if (!row) throw new Error("Document not found.");
  if (!hasDraftReference({ draftNumber: row.draft_number, number: row.number })) return row.number;
  const number = allocateNumber(sqlite, kind);
  sqlite.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(number, documentId);
  return number;
}

/** Money paid back to a customer is a payment, money back from a supplier a receipt: refunds take their numbers from those two series. */
const REFUND_SERIES = { customer: "supplierPayment", supplier: "receipt" } as const;

/** The number of a refund being saved: the next payment or receipt number when it posts now, a draft reference otherwise. */
export const allocateRefundNumber = (sqlite: Database.Database, side: keyof typeof REFUND_SERIES, postsNow: boolean) =>
  allocateDocumentNumber(sqlite, REFUND_SERIES[side], postsNow);

/** The number a refund is posted under: a draft reference makes way for the next number, one that has a number (older drafts do) keeps it. */
export function refundNumberAtPosting(sqlite: Database.Database, side: keyof typeof REFUND_SERIES, number: string) {
  const { prefix } = columns[POSTING_NUMBERED[REFUND_SERIES[side]].draftKind];
  const draftPrefix = sqlite.prepare(`SELECT ${prefix} FROM business_accounting_settings WHERE id = 'default'`).pluck().get() as string;
  return number.startsWith(draftPrefix) ? allocateRefundNumber(sqlite, side, true) : number;
}

/** The reference a draft of other money carries: from the series receipts and payments use. */
export const allocateOtherMoneyDraftNumber = (sqlite: Database.Database, type: "money_in" | "money_out") =>
  allocateNumber(sqlite, type === "money_in" ? "receiptDraft" : "supplierPaymentDraft");

/**
 * The number other money is posted under. A draft keeps no second number: one
 * that has a number of the final series already (older drafts do) keeps it,
 * a draft reference makes way for the next number.
 */
export function otherMoneyNumberAtPosting(sqlite: Database.Database, draftNumber: string | null) {
  const prefix = sqlite.prepare("SELECT bank_transaction_prefix FROM business_accounting_settings WHERE id = 'default'").pluck().get() as string;
  const isFinal = draftNumber?.startsWith(prefix) && /^\d+$/.test(draftNumber.slice(prefix.length));
  return isFinal ? draftNumber! : allocateNumber(sqlite, "bankTransaction");
}

/** Highest numeric suffix among issued (fiscal) numbers that use `prefix`. */
export function highestIssuedNumber(sqlite: Database.Database, kind: PostingNumberedKind, prefix: string) {
  const { table, column } = POSTING_NUMBERED[kind];
  const refunds = kind === "receipt" ? "supplier_refunds" : kind === "supplierPayment" ? "customer_refunds" : null;
  const rows = sqlite.prepare(`
    SELECT ${column} AS number FROM ${table}
    WHERE substr(${column}, 1, @length) = @prefix AND (draft_number IS NULL OR draft_number <> ${column})
    ${refunds ? `UNION ALL SELECT refund_number FROM ${refunds} WHERE substr(refund_number, 1, @length) = @prefix AND document_status IN ('posted', 'void')` : ""}
  `).all({ length: prefix.length, prefix }) as { number: string }[];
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
