import type Database from "better-sqlite3";
import { evaluateApprovalRequirement } from "@/modules/approvals/approval-policy";

/**
 * Money paid to employees follows the approval rule of payments, as other
 * money out does. Payroll has no approval queue: whoever needs approval saves
 * a draft, and someone who may post it does.
 */
export function assertMayPayOut(businessId: string, userId: string, sqlite: Database.Database, totalMinor: number) {
  if (evaluateApprovalRequirement(businessId, userId, "supplier_payment", totalMinor, sqlite).requiresApproval) throw new Error("Ask an approver to post this.");
}
