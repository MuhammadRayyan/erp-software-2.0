"use server";

import type { ActionResult } from "@/lib/action-result";
import type { BatchActionResult } from "@/modules/shared/batch";
import type { PartySide } from "./credit-sources";
import { refundInputSchema } from "./party-credit-input";
import { createRefund, deleteDraftRefund, submitOrPostDraftRefund, updateRefund, voidRefund } from "./refund-service";
import {
  batchSettlementDocumentAction,
  createSettlementDocumentAction,
  deleteDraftSettlementDocumentAction,
  submitOrPostDraftSettlementDocumentAction,
  updateSettlementDocumentAction,
  voidSettlementDocumentAction,
  type SettlementActionResult,
  type SettlementActionTarget,
} from "./settlement-document-action-helpers";

const shared = {
  schema: refundInputSchema,
  numberColumn: "refund_number",
  messages: {
    invalidInput: "Check the refund fields.",
    submittedNotice: "Refund submitted for approval",
    postedNotice: "Refund posted",
    updatedNotice: "Refund updated",
    updateFailed: "The refund could not be updated.",
    createFailed: "The refund could not be posted.",
    voidFailed: "The refund could not be voided.",
    submitFailed: "The refund could not be submitted.",
    deleteFailed: "The draft refund could not be deleted.",
  },
};

const TARGETS = {
  // A refund shows on the receipts and notes it pays back, on its party, in the bank account and in the list of money the same way.
  customer: { ...shared, module: "sales", section: "sales/refunds", invoices: "sales/invoices", source: "customer_refund", table: "customer_refunds", related: ["purchases/payments", { layout: "sales" }, { layout: "customers" }, { layout: "banking" }] },
  supplier: { ...shared, module: "purchases", section: "purchases/refunds", invoices: "purchases/invoices", source: "supplier_refund", table: "supplier_refunds", related: ["sales/receipts", { layout: "purchases" }, { layout: "suppliers" }, { layout: "banking" }] },
} satisfies Record<PartySide, SettlementActionTarget>;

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

export async function voidRefundAction(businessId: string, side: PartySide, refundId: string): Promise<ActionResult> {
  return voidSettlementDocumentAction(targetOf(side), businessId, refundId, (userId) => voidRefund(businessId, userId, side, refundId));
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
  return deleteDraftSettlementDocumentAction(targetOf(side), businessId, (userId) => deleteDraftRefund(businessId, userId, side, refundId));
}

export async function batchVoidRefundsAction(businessId: string, side: PartySide, ids: string[]): Promise<BatchActionResult> {
  return batchSettlementDocumentAction(targetOf(side), businessId, ids, ["overview"], (userId, id) => voidRefund(businessId, userId, side, id));
}

export async function batchDeleteDraftRefundsAction(businessId: string, side: PartySide, ids: string[]): Promise<BatchActionResult> {
  return batchSettlementDocumentAction(targetOf(side), businessId, ids, ["approvals"], (userId, id) => deleteDraftRefund(businessId, userId, side, id));
}
