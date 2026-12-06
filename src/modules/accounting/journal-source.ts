export function journalSourceLabel(sourceType: string) {
  const labels: Record<string, string> = {
    sales_invoice: "Sales Invoice",
    sales_invoice_void: "Sales Invoice Void",
    sales_invoice_superseded: "Sales Invoice (superseded version)",
    sales_invoice_amendment: "Sales Invoice Amendment Reversal",
    receipt: "Receipt",
    receipt_void: "Receipt Reversal",
    sales_credit_note: "Sales Credit Note",
    sales_credit_note_void: "Sales Credit Note Void",
    sales_credit_note_superseded: "Sales Credit Note (superseded version)",
    sales_credit_note_amendment: "Sales Credit Note Amendment Reversal",
    purchase_invoice: "Purchase Invoice",
    purchase_invoice_void: "Purchase Invoice Void",
    purchase_invoice_superseded: "Purchase Invoice (superseded version)",
    purchase_invoice_amendment: "Purchase Invoice Amendment Reversal",
    sales_credit_note_allocation: "Credit Note Applied",
    sales_credit_note_allocation_void: "Credit Note Application Removed",
    debit_note_allocation: "Debit Note Applied",
    debit_note_allocation_void: "Debit Note Application Removed",
    receipt_credit_allocation: "Receipt Credit Applied",
    receipt_credit_allocation_void: "Receipt Credit Application Removed",
    supplier_payment_credit_allocation: "Payment Credit Applied",
    supplier_payment_credit_allocation_void: "Payment Credit Application Removed",
    receipt_allocation_removal: "Receipt Allocation Removed",
    receipt_allocation_removal_void: "Receipt Allocation Removal Reversal",
    supplier_payment_allocation_removal: "Payment Allocation Removed",
    supplier_payment_allocation_removal_void: "Payment Allocation Removal Reversal",
    customer_refund: "Customer Refund",
    customer_refund_void: "Customer Refund Void",
    supplier_refund: "Supplier Refund",
    supplier_refund_void: "Supplier Refund Void",
    supplier_payment: "Supplier Payment",
    supplier_payment_void: "Supplier Payment Reversal",
    delivery_note: "Delivery Note",
    delivery_note_void: "Delivery Note Void",
    debit_note: "Debit Note",
    debit_note_void: "Debit Note Void",
    debit_note_superseded: "Debit Note (superseded version)",
    debit_note_amendment: "Debit Note Amendment Reversal",
    stock_adjustment: "Stock Adjustment",
    stock_adjustment_void: "Stock Adjustment Void",
    bank_transaction: "Bank Transaction",
    bank_transaction_void: "Bank Transaction Void",
    bank_transfer: "Bank Transfer",
    bank_transfer_void: "Bank Transfer Void",
    payslip: "Payslip",
    payslip_void: "Payslip Void",
    gratuity_accrual: "Gratuity Accrual",
    gratuity_accrual_reversal: "Gratuity Accrual Reversal",
    goods_receipt: "Goods Receipt",
    goods_receipt_void: "Goods Receipt Void",
    pdc_receive: "PDC Received / Issued",
    pdc_clear: "PDC Cleared",
    pdc_bounce: "PDC Bounced",
    pdc_cancel: "PDC Cancelled",
    opening_balance: "Opening Balance",
    fx_revaluation: "FX Revaluation",
    fx_revaluation_reversal: "FX Revaluation Reversal",
    fx_revaluation_void: "FX Revaluation Void",
    fx_revaluation_reversal_void: "FX Revaluation Reversal Void",
  };
  return labels[sourceType] ?? sourceType.replaceAll("_", " ");
}

export function journalSourceHref(businessId: string, sourceType: string, sourceId: string) {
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
