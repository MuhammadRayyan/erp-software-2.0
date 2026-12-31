"use server";

import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import type { ActionResult } from "@/lib/action-result";
import { errorLinks } from "@/lib/document-links";
import { openSaved } from "@/lib/open-saved";
import { matchRecordedMoney } from "@/modules/banking/matching-service";
import { APPROVALS_AND_OVERVIEW, actionErrorMessage, revalidateBusinessDocument } from "@/modules/documents/engine/document-action-helpers";
import type { BatchActionResult } from "@/modules/shared/batch";
import type { PartySide } from "./credit-sources";
import { refundInputSchema, supplierMoneyInputSchema } from "./party-credit-input";
import { getSupplierMoneyOptions, recordMoneyFromSupplier, type SupplierMoneyOptions } from "./supplier-receipt-service";
import { createRefund, deleteDraftRefund, submitOrPostDraftRefund, updateRefund } from "./refund-service";
import { batchSettlementDocumentAction, createSettlementDocumentAction, deleteDraftSettlementDocumentAction, submitOrPostDraftSettlementDocumentAction, updateSettlementDocumentAction, type SettlementActionResult, type SettlementActionTarget } from "./settlement-document-action-helpers";

const shared = {
  schema: refundInputSchema,
  numberColumn: "refund_number",
  messages: {
    invalidInput: "Check the refund fields.",
    submittedNotice: "Refund submitted for approval",
    postedNotice: "Refund posted",
    updateFailed: "The refund could not be updated.",
    createFailed: "The refund could not be posted.",
    voidFailed: "The refund could not be cancelled.",
    submitFailed: "The refund could not be submitted.",
    deleteFailed: "The draft refund could not be deleted.",
  },
};

const TARGETS = {
  // A refund shows on the receipts and notes it pays back, on its party, in the bank account and in the list of money the same way.
  customer: { ...shared, messages: { ...shared.messages, postedNotice: "Payment posted" }, module: "sales", section: "sales/refunds", invoices: "sales/invoices", source: "customer_refund", table: "customer_refunds", related: ["purchases/payments", { layout: "sales" }, { layout: "customers" }, { layout: "banking" }] },
  supplier: { ...shared, messages: { ...shared.messages, postedNotice: "Receipt posted" }, module: "purchases", section: "purchases/refunds", invoices: "purchases/invoices", source: "supplier_refund", table: "supplier_refunds", related: ["sales/receipts", { layout: "purchases" }, { layout: "suppliers" }, { layout: "banking" }] },
} satisfies Record<PartySide, SettlementActionTarget>;

/** What a receipt from a supplier can be for, beyond what he owes: his paid invoices and the accounts of other income. */
export async function getSupplierMoneyOptionsAction(businessId: string, supplierId: string, currencyCode: string): Promise<{ options?: SupplierMoneyOptions; error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    return { options: getSupplierMoneyOptions(businessId, user.id, String(supplierId), String(currencyCode)) };
  } catch (error) {
    return { error: actionErrorMessage(error, "This could not be loaded. Try again.") };
  }
}

/** Money from a supplier that is more than he owes, with what the rest is for. */
export async function recordMoneyFromSupplierAction(businessId: string, input: unknown): Promise<SettlementActionResult> {
  const parsed = supplierMoneyInputSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]> };
  let made: ReturnType<typeof recordMoneyFromSupplier>;
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    made = recordMoneyFromSupplier(businessId, user.id, parsed.data);
    matchRecordedMoney(businessId, user.id, parsed.data.statementLineId, made.records);
  } catch (error) {
    return { error: actionErrorMessage(error, "The receipt could not be posted."), links: errorLinks(error) };
  }
  revalidateBusinessDocument(businessId, "purchases/refunds", [], ["sales/receipts", ...APPROVALS_AND_OVERVIEW, ...TARGETS.supplier.related]);
  const posted = made.parts ? `Two receipts posted, ${made.parts.join(" and ")}` : "Receipt posted";
  return openSaved(businessId, { path: `/b/${businessId}/${made.path}`, notice: made.documentStatus === "pending_approval" ? "Submitted for approval" : posted, created: true });
}

/** The side comes from the browser. */
function targetOf(side: PartySide) {
  if (!Object.hasOwn(TARGETS, side)) throw new Error("Unknown party side.");
  return TARGETS[side];
}

export async function createRefundAction(
  businessId: string,
  side: PartySide,
  input: unknown,
  afterSave: "view" | "stay" = "view",
): Promise<SettlementActionResult> {
  return createSettlementDocumentAction(targetOf(side), businessId, input, afterSave, (userId, data) => {
    const { id, refundNumber, documentStatus } = createRefund(businessId, userId, side, data);
    return { id, paymentNumber: refundNumber, documentStatus };
  });
}

export async function updateRefundAction(businessId: string, side: PartySide, refundId: string, input: unknown): Promise<SettlementActionResult> {
  return updateSettlementDocumentAction(targetOf(side), businessId, refundId, input, (userId, data) => updateRefund(businessId, userId, side, refundId, data));
}

export async function submitOrPostDraftRefundAction(
  businessId: string,
  side: PartySide,
  refundId: string,
  intent: "post" | "submit_approval" = "post",
): Promise<ActionResult<{ documentStatus: string }>> {
  return submitOrPostDraftSettlementDocumentAction(targetOf(side), businessId, refundId, intent, (userId) =>
    submitOrPostDraftRefund(businessId, userId, side, refundId, intent));
}

export async function deleteDraftRefundAction(businessId: string, side: PartySide, refundId: string): Promise<ActionResult> {
  return deleteDraftSettlementDocumentAction(targetOf(side), businessId, refundId, (userId) => deleteDraftRefund(businessId, userId, side, refundId));
}

export async function batchDeleteDraftRefundsAction(businessId: string, side: PartySide, ids: string[]): Promise<BatchActionResult> {
  return batchSettlementDocumentAction(targetOf(side), businessId, ids, ["approvals"], (userId, id) => deleteDraftRefund(businessId, userId, side, id));
}
