import { getBusinessAccess, hasActionPermission } from "./permissions";
import type { PermissionScope } from "./module-access";

const documentModules = {
  "sales-invoice": "sales",
  "sales-credit-note": "sales",
  "sales-quote": "sales",
  "sales-order": "sales",
  "sales-proforma": "sales",
  "purchase-proforma": "purchases",
  "delivery-note": "delivery-notes",
  "purchase-quote": "purchases",
  "purchase-order": "purchases",
  "purchase-invoice": "purchases",
  "debit-note": "purchases",
  "goods-receipt": "goods-receipts",
  "sales-receipt": "sales",
  "receipt": "sales",
  "purchase-payment": "purchases",
  "supplier-payment": "purchases",
  "payment": "purchases",
  "customer-refund": "sales",
  "supplier-refund": "purchases",
  "money-in": "banking",
  "money-out": "expenses",
  "payslip": "payroll",
  "employee-advance": "payroll",
  "customer-statement": "sales",
  "supplier-statement": "purchases",
} as const satisfies Record<string, PermissionScope>;

type PdfDocumentType = keyof typeof documentModules;

export function getDocumentPdfModule(documentType: string): PermissionScope | null {
  return documentModules[documentType as PdfDocumentType] ?? null;
}

export function getDocumentPdfAccess(
  businessId: string,
  userId: string,
  documentType: string,
) {
  const requiredModule = getDocumentPdfModule(documentType);
  if (!requiredModule) return null;
  const access = getBusinessAccess(businessId, userId);
  if (!access || !hasActionPermission(businessId, userId, requiredModule, "export")) return null;
  return access;
}
