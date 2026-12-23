export function journalSourceLabel(sourceType: string) {
  const labels: Record<string, string> = {
    manual_journal: "Journal entry",
    manual_journal_void: "Journal entry void",
    general: "Imported journal entry",
    sales_invoice: "Sales invoice",
    sales_invoice_void: "Sales invoice void",
    sales_invoice_superseded: "Sales invoice (superseded version)",
    sales_invoice_amendment: "Sales invoice amendment reversal",
    receipt: "Receipt",
    receipt_void: "Receipt reversal",
    sales_credit_note: "Sales credit note",
    sales_credit_note_void: "Sales credit note void",
    sales_credit_note_superseded: "Sales credit note (superseded version)",
    sales_credit_note_amendment: "Sales credit note amendment reversal",
    purchase_invoice: "Purchase invoice",
    purchase_invoice_void: "Purchase invoice void",
    purchase_invoice_superseded: "Purchase invoice (superseded version)",
    purchase_invoice_amendment: "Purchase invoice amendment reversal",
    sales_credit_note_allocation: "Credit note applied",
    sales_credit_note_allocation_void: "Credit note application removed",
    debit_note_allocation: "Debit note applied",
    debit_note_allocation_void: "Debit note application removed",
    receipt_credit_allocation: "Receipt credit applied",
    receipt_credit_allocation_void: "Receipt credit application removed",
    supplier_payment_credit_allocation: "Payment credit applied",
    supplier_payment_credit_allocation_void: "Payment credit application removed",
    receipt_allocation_removal: "Receipt allocation removed",
    receipt_allocation_removal_void: "Receipt allocation removal reversal",
    supplier_payment_allocation_removal: "Payment allocation removed",
    supplier_payment_allocation_removal_void: "Payment allocation removal reversal",
    customer_refund: "Customer refund",
    customer_refund_void: "Customer refund void",
    supplier_refund: "Supplier refund",
    supplier_refund_void: "Supplier refund void",
    supplier_payment: "Payment",
    supplier_payment_void: "Payment reversal",
    delivery_note: "Delivery note",
    delivery_note_void: "Delivery note void",
    debit_note: "Debit note",
    debit_note_void: "Debit note void",
    debit_note_superseded: "Debit note (superseded version)",
    debit_note_amendment: "Debit note amendment reversal",
    stock_adjustment: "Stock adjustment",
    stock_adjustment_void: "Stock adjustment void",
    bank_transaction: "Bank transaction",
    bank_transaction_void: "Bank transaction void",
    bank_transfer: "Bank transfer",
    bank_transfer_void: "Bank transfer void",
    payslip: "Payslip",
    payslip_void: "Payslip void",
    gratuity_accrual: "Gratuity accrual",
    gratuity_accrual_reversal: "Gratuity accrual reversal",
    goods_receipt: "Goods receipt",
    goods_receipt_void: "Goods receipt void",
    pdc_receive: "PDC received / issued",
    pdc_clear: "PDC cleared",
    pdc_bounce: "PDC bounced",
    pdc_cancel: "PDC cancelled",
    opening_balance: "Opening balance",
    fx_revaluation: "FX revaluation",
    fx_revaluation_reversal: "FX revaluation reversal",
    fx_revaluation_void: "FX revaluation void",
    fx_revaluation_reversal_void: "FX revaluation reversal void",
  };
  if (labels[sourceType]) return labels[sourceType];
  const words = sourceType.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function journalSourceHref(businessId: string, sourceType: string, sourceId: string) {
  if (sourceType === "manual_journal" || sourceType === "manual_journal_void") {
    return `/b/${businessId}/accounting/journal/${sourceId}`;
  }
  if (sourceType === "sales_invoice" || sourceType === "sales_invoice_void") {
    return `/b/${businessId}/sales/invoices/${sourceId}`;
  }
  // Amendment entries use `<documentId>:<revision>` as their source id.
  if (sourceType === "sales_invoice_superseded" || sourceType === "sales_invoice_amendment") {
    return `/b/${businessId}/sales/invoices/${sourceId.split(":")[0]}`;
  }
  if (sourceType === "sales_credit_note_superseded" || sourceType === "sales_credit_note_amendment") {
    return `/b/${businessId}/sales/credit-notes/${sourceId.split(":")[0]}`;
  }
  if (sourceType === "debit_note_superseded" || sourceType === "debit_note_amendment") {
    return `/b/${businessId}/purchases/debit-notes/${sourceId.split(":")[0]}`;
  }
  if (sourceType === "purchase_invoice_superseded" || sourceType === "purchase_invoice_amendment") {
    return `/b/${businessId}/purchases/invoices/${sourceId.split(":")[0]}`;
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
  if (sourceType.startsWith("fx_revaluation")) {
    return `/b/${businessId}/accounting/fx-revaluation?run=${sourceId}`;
  }
  if (sourceType === "gratuity_accrual" || sourceType === "gratuity_accrual_reversal") {
    return `/b/${businessId}/payroll/gratuity`;
  }
  // Refunds and credit applications have no page; this route opens their source document.
  if (/^(customer_refund|supplier_refund|receipt_credit_allocation|supplier_payment_credit_allocation|sales_credit_note_allocation|debit_note_allocation|receipt_allocation_removal|supplier_payment_allocation_removal)(_void)?$/.test(sourceType)) {
    return `/b/${businessId}/sources/${sourceType}/${encodeURIComponent(sourceId)}`;
  }
  if (sourceType.startsWith("pdc_")) {
    return `/b/${businessId}/banking/pdcs/${encodeURIComponent(sourceId)}`;
  }
  return null;
}
