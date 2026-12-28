import { templateTypeOf } from "@/modules/document-templates/document-capabilities";

/** The document name shown in an email's header, by document type. Safe for client and server. */
const LABELS: Record<string, string> = {
  "sales-invoice": "Invoice",
  "sales-credit-note": "Credit note",
  "sales-quote": "Quote",
  "sales-order": "Sales order",
  "sales-proforma": "Pro forma invoice",
  "purchase-proforma": "Pro forma invoice",
  "delivery-note": "Delivery note",
  "purchase-quote": "Quote request",
  "purchase-order": "Purchase order",
  "purchase-invoice": "Purchase invoice",
  "debit-note": "Debit note",
  "goods-receipt": "Goods receipt",
  "sales-receipt": "Receipt",
  receipt: "Receipt",
  "supplier-payment": "Payment",
  "purchase-payment": "Payment",
  payment: "Payment",
  payslip: "Payslip",
  "employee-advance": "Employee advance",
  "customer-statement": "Statement of account",
  "supplier-statement": "Statement of account",
};

export function documentEmailLabel(documentType: string): string {
  return LABELS[templateTypeOf(documentType)] ?? "Document";
}
