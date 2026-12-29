export const MATCH_SOURCE_TYPES = ["receipt", "supplier_payment", "customer_refund", "supplier_refund", "bank_transaction", "bank_transfer", "salary_payment", "employee_advance", "employee_advance_repayment"] as const;
export type MatchSourceType = (typeof MATCH_SOURCE_TYPES)[number];

export type MatchSourceRef = { sourceType: MatchSourceType; sourceId: string };

export type MatchCandidate = {
  sourceType: MatchSourceType;
  sourceId: string;
  sourceNumber: string;
  date: string;
  amountMinor: number;
  party: string | null;
  description: string | null;
  reference: string | null;
  journalEntryId: string;
  dateDistance: number;
  /** Close enough in date to be proposed. */
  near: boolean;
  referenceMatch: boolean;
};

export function getSourceHref(businessId: string, sourceType: string, sourceId: string) {
  if (sourceType === "receipt") return `/b/${businessId}/sales/receipts/${sourceId}`;
  if (sourceType === "supplier_payment") return `/b/${businessId}/purchases/payments/${sourceId}`;
  if (sourceType === "customer_refund") return `/b/${businessId}/sales/refunds/${sourceId}`;
  if (sourceType === "supplier_refund") return `/b/${businessId}/purchases/refunds/${sourceId}`;
  if (sourceType === "bank_transaction") return `/b/${businessId}/banking/transactions/${sourceId}`;
  if (sourceType === "bank_transfer") return `/b/${businessId}/banking/transfers/${sourceId}`;
  if (sourceType === "salary_payment") return `/b/${businessId}/payroll/payments/${sourceId}`;
  if (sourceType === "employee_advance") return `/b/${businessId}/payroll/advances/${sourceId}`;
  if (sourceType === "employee_advance_repayment") return `/b/${businessId}/sources/${sourceType}/${sourceId}`;
  return null;
}
