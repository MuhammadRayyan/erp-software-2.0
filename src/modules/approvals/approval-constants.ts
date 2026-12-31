import type { ActionKey, ModuleKey } from "@/core/permissions/module-access";

export const APPROVAL_ENTITY_CONFIG = {
  sales_invoice: {
    label: "Sales invoice",
    covers: "Sales credit notes too.",
    module: "sales" as ModuleKey,
    defaultAction: "post" as ActionKey,
    table: "sales_invoices",
    numberColumn: "invoice_number",
    statusColumn: "document_status",
    detailUrl: (businessId: string, id: string) => `/b/${businessId}/sales/invoices/${id}`,
  },
  purchase_invoice: {
    label: "Purchase invoice",
    covers: "Debit notes too.",
    module: "purchases" as ModuleKey,
    defaultAction: "post" as ActionKey,
    table: "purchase_invoices",
    numberColumn: "internal_number",
    statusColumn: "document_status",
    detailUrl: (businessId: string, id: string) => `/b/${businessId}/purchases/invoices/${id}`,
  },
  purchase_order: {
    label: "Purchase order",
    module: "purchases" as ModuleKey,
    defaultAction: "approve" as ActionKey,
    table: "purchase_orders",
    numberColumn: "order_number",
    statusColumn: "status",
    detailUrl: (businessId: string, id: string) => `/b/${businessId}/purchases/orders/${id}`,
  },
  supplier_payment: {
    label: "Payment",
    covers: "Refunds to customers, other money out, salaries and employee advances too.",
    module: "purchases" as ModuleKey,
    defaultAction: "post" as ActionKey,
    table: "supplier_payments",
    numberColumn: "payment_number",
    statusColumn: "document_status",
    detailUrl: (businessId: string, id: string) => `/b/${businessId}/purchases/payments/${id}`,
  },
  receipt: {
    label: "Receipt",
    covers: "Refunds from suppliers, other money in and advances paid back too.",
    module: "sales" as ModuleKey,
    defaultAction: "post" as ActionKey,
    table: "receipts",
    numberColumn: "receipt_number",
    statusColumn: "document_status",
    detailUrl: (businessId: string, id: string) => `/b/${businessId}/sales/receipts/${id}`,
  },
  customer_refund: {
    label: "Customer refund",
    module: "sales" as ModuleKey,
    defaultAction: "post" as ActionKey,
    table: "customer_refunds",
    numberColumn: "refund_number",
    statusColumn: "document_status",
    detailUrl: (businessId: string, id: string) => `/b/${businessId}/sales/refunds/${id}`,
  },
  supplier_refund: {
    label: "Supplier refund",
    module: "purchases" as ModuleKey,
    defaultAction: "post" as ActionKey,
    table: "supplier_refunds",
    numberColumn: "refund_number",
    statusColumn: "document_status",
    detailUrl: (businessId: string, id: string) => `/b/${businessId}/purchases/refunds/${id}`,
  },
} as const;

export type ApprovalEntityType = keyof typeof APPROVAL_ENTITY_CONFIG;

/**
 * Refunds have no rule of their own: money going out to a customer follows the
 * rule of payments, money coming back from a supplier the rule of receipts.
 */
export const approvalRuleTypeOf = (entityType: string): string =>
  entityType === "customer_refund" ? "supplier_payment" : entityType === "supplier_refund" ? "receipt" : entityType;

/** What someone reads who can only save a draft, on the form, on the draft's page and when posting is refused. */
export const ASK_APPROVER_TO_POST = "Ask an approver to post this.";

/** Whether an amount in the base currency reaches the limit a form got from `approvalLimit`; null: not known yet, so only a limit of 0 counts. */
export const reachesApprovalLimit = (limit: number | null, baseTotalMinor: number | null) =>
  limit !== null && (limit === 0 || (baseTotalMinor !== null && baseTotalMinor >= limit));

export interface ApprovalRuleRecord {
  id: string;
  entityType: string;
  module: string;
  isEnabled: boolean;
  thresholdMinor: number;
  requireCheckerSeparation: boolean;
  updatedAt: string;
}

export interface ApprovalEvaluation {
  requiresApproval: boolean;
  reason: "user_policy" | "spend_threshold" | "none";
  ruleEnabled: boolean;
  thresholdMinor: number;
  requireCheckerSeparation: boolean;
}
