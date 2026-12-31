/** An edited document's earlier posting and its reversal: `<type>_superseded` / `<type>_amendment`, with `<documentId>:<revision>` as source id. */
const AMENDMENT_SUFFIX = /_(superseded|amendment)$/;

/**
 * The Journal page opens on the entries people made themselves; `?type=all`
 * lists everything the documents posted too.
 */
export const ALL_ENTRIES = "all";
export const journalListQuery = <T extends { type: string }>(query: T): T => ({ ...query, type: query.type === ALL_ENTRIES ? "" : query.type || "manual_journal" });

/** Tools that are opened from the chart of accounts and the journal, not from the menu. */
export const BULK_ACCOUNT_CHANGE = "Change accounts in bulk";
export const MONTH_END_RATES = "Exchange rates at month end";

export function journalSourceLabel(sourceType: string): string {
  const amended = AMENDMENT_SUFFIX.exec(sourceType);
  if (amended) return `${journalSourceLabel(sourceType.slice(0, amended.index))}${amended[1] === "superseded" ? " (earlier version)" : " amendment reversal"}`;
  const labels: Record<string, string> = {
    manual_journal: "Journal entry",
    manual_journal_void: "Journal entry cancelled",
    general: "Imported journal entry",
    sales_invoice: "Sales invoice",
    sales_invoice_void: "Sales invoice cancelled",
    receipt: "Receipt",
    receipt_void: "Receipt reversal",
    sales_credit_note: "Sales credit note",
    sales_credit_note_void: "Sales credit note cancelled",
    purchase_invoice: "Purchase invoice",
    purchase_invoice_void: "Purchase invoice cancelled",
    sales_credit_note_allocation: "Credit note used on an invoice",
    sales_credit_note_allocation_void: "Credit note taken off an invoice",
    debit_note_allocation: "Debit note used on an invoice",
    debit_note_allocation_void: "Debit note taken off an invoice",
    receipt_credit_allocation: "Receipt used on an invoice",
    receipt_credit_allocation_void: "Receipt taken off an invoice",
    supplier_payment_credit_allocation: "Payment used on an invoice",
    supplier_payment_credit_allocation_void: "Payment taken off an invoice",
    receipt_allocation_removal: "Receipt taken off an invoice",
    receipt_allocation_removal_void: "Receipt taken off an invoice, reversed",
    supplier_payment_allocation_removal: "Payment taken off an invoice",
    supplier_payment_allocation_removal_void: "Payment taken off an invoice, reversed",
    customer_refund: "Customer refund",
    customer_refund_void: "Customer refund cancelled",
    supplier_refund: "Supplier refund",
    supplier_refund_void: "Supplier refund cancelled",
    supplier_payment: "Payment",
    supplier_payment_void: "Payment reversal",
    delivery_note: "Delivery note",
    delivery_note_void: "Delivery note cancelled",
    debit_note: "Debit note",
    debit_note_void: "Debit note cancelled",
    stock_adjustment: "Stock adjustment",
    stock_adjustment_void: "Stock adjustment cancelled",
    bank_transaction: "Bank transaction",
    bank_transaction_void: "Bank transaction cancelled",
    bank_transfer: "Bank transfer",
    bank_transfer_void: "Bank transfer cancelled",
    payslip: "Payslip",
    payslip_void: "Payslip cancelled",
    salary_payment: "Salary payment",
    salary_payment_void: "Salary payment cancelled",
    employee_advance: "Employee advance",
    employee_advance_void: "Employee advance cancelled",
    employee_advance_repayment: "Advance repayment",
    employee_advance_repayment_void: "Advance repayment cancelled",
    gratuity_accrual: "Gratuity set aside",
    gratuity_accrual_reversal: "Gratuity set aside, undone",
    goods_receipt: "Goods receipt",
    goods_receipt_void: "Goods receipt cancelled",
    pdc_receive: "PDC received / issued",
    pdc_clear: "PDC cleared",
    pdc_bounce: "PDC bounced",
    pdc_cancel: "PDC cancelled",
    opening_balance: "Opening balances",
    fx_revaluation: "FX revaluation",
    fx_revaluation_reversal: "FX revaluation reversal",
    fx_revaluation_bank: "FX revaluation of bank accounts",
    fx_revaluation_void: "FX revaluation cancelled",
    fx_revaluation_reversal_void: "FX revaluation reversal cancelled",
  };
  if (labels[sourceType]) return labels[sourceType];
  const words = sourceType.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function journalSourceHref(businessId: string, sourceType: string, sourceId: string): string | null {
  if (AMENDMENT_SUFFIX.test(sourceType)) {
    const href = journalSourceHref(businessId, sourceType.replace(AMENDMENT_SUFFIX, ""), sourceId.split(":")[0]);
    // An exchange difference of an edited receipt or payment: the allocation it belonged to is gone.
    return href?.includes("/sources/") ? null : href;
  }
  if (sourceType === "manual_journal" || sourceType === "manual_journal_void") {
    return `/b/${businessId}/accounting/journal/${sourceId}`;
  }
  if (sourceType === "sales_invoice" || sourceType === "sales_invoice_void") {
    return `/b/${businessId}/sales/invoices/${sourceId}`;
  }
  if (sourceType === "receipt" || sourceType === "receipt_void") {
    return `/b/${businessId}/sales/receipts/${sourceId}`;
  }
  if (sourceType === "sales_credit_note" || sourceType === "sales_credit_note_void") {
    return `/b/${businessId}/sales/credit-notes/${sourceId}`;
  }
  if (sourceType === "purchase_invoice" || sourceType === "purchase_invoice_void") {
    return `/b/${businessId}/purchases/invoices/${sourceId}`;
  }
  if (sourceType === "debit_note" || sourceType === "debit_note_void") {
    return `/b/${businessId}/purchases/debit-notes/${sourceId}`;
  }
  if (sourceType === "supplier_payment" || sourceType === "supplier_payment_void") {
    return `/b/${businessId}/purchases/payments/${sourceId}`;
  }
  if (sourceType === "customer_refund" || sourceType === "customer_refund_void") {
    return `/b/${businessId}/sales/refunds/${sourceId}`;
  }
  if (sourceType === "supplier_refund" || sourceType === "supplier_refund_void") {
    return `/b/${businessId}/purchases/refunds/${sourceId}`;
  }
  if (sourceType === "delivery_note" || sourceType === "delivery_note_void") {
    return `/b/${businessId}/sales/delivery-notes/${sourceId}`;
  }
  if (sourceType === "goods_receipt" || sourceType === "goods_receipt_void") {
    return `/b/${businessId}/purchases/goods-receipts/${sourceId}`;
  }
  if (sourceType === "stock_adjustment" || sourceType === "stock_adjustment_void") {
    return `/b/${businessId}/inventory/adjustments/${sourceId}`;
  }
  if (sourceType === "bank_transaction" || sourceType === "bank_transaction_void") {
    return `/b/${businessId}/banking/transactions/${sourceId}`;
  }
  if (sourceType === "bank_transfer" || sourceType === "bank_transfer_void") {
    return `/b/${businessId}/banking/transfers/${sourceId}`;
  }
  if (sourceType === "payslip" || sourceType === "payslip_void") {
    return `/b/${businessId}/payroll/payslips/${sourceId}`;
  }
  if (sourceType === "salary_payment" || sourceType === "salary_payment_void") {
    return `/b/${businessId}/payroll/payments/${sourceId}`;
  }
  if (sourceType === "employee_advance" || sourceType === "employee_advance_void") {
    return `/b/${businessId}/payroll/advances/${sourceId}`;
  }
  if (sourceType.startsWith("fx_revaluation")) {
    return `/b/${businessId}/accounting/fx-revaluation?run=${sourceId}`;
  }
  if (sourceType === "gratuity_accrual" || sourceType === "gratuity_accrual_reversal") {
    return `/b/${businessId}/payroll/end-of-service?tab=set-aside`;
  }
  // Applied credit and advance repayments have no page; this route opens the document they came from.
  if (/^(employee_advance_repayment|receipt_credit_allocation|supplier_payment_credit_allocation|sales_credit_note_allocation|debit_note_allocation|receipt_allocation_removal|supplier_payment_allocation_removal)(_void)?$/.test(sourceType)) {
    return `/b/${businessId}/sources/${sourceType}/${encodeURIComponent(sourceId)}`;
  }
  if (sourceType === "opening_balance") return `/b/${businessId}/settings/opening-balances`;
  if (sourceType.startsWith("pdc_")) {
    return `/b/${businessId}/banking/pdcs/${encodeURIComponent(sourceId)}`;
  }
  return null;
}
