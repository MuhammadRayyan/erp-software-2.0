"use server";

import { receiptInputSchema } from "./receipt-input";
import { createReceipt, updateReceipt, voidReceipt, submitOrPostDraftReceipt, deleteDraftReceipt } from "./receipt-service";
import type { BatchActionResult } from "@/modules/shared/batch";
import type { ActionResult } from "@/lib/action-result";
import {
  batchSettlementDocumentAction,
  createSettlementDocumentAction,
  deleteDraftSettlementDocumentAction,
  submitOrPostDraftSettlementDocumentAction,
  updateSettlementDocumentAction,
  voidSettlementDocumentAction,
  type SettlementActionResult,
  type SettlementActionTarget,
} from "@/modules/settlement/settlement-document-action-helpers";

export type ReceiptActionResult = SettlementActionResult;

const RECEIPTS = {
  module: "sales",
  section: "sales/receipts",
  /** The invoice list shows what each receipt settled. */
  invoices: "sales/invoices",
  schema: receiptInputSchema,
  source: "receipt",
  table: "receipts",
  numberColumn: "receipt_number",
  messages: {
    invalidInput: "Check the receipt fields.",
    submittedNotice: "Receipt submitted for approval",
    postedNotice: "Receipt posted",
    updatedNotice: "Receipt updated",
    updateFailed: "The receipt could not be updated.",
    createFailed: "The receipt could not be posted.",
    voidFailed: "The receipt could not be voided.",
    submitFailed: "The Receipt could not be submitted.",
    deleteFailed: "The draft receipt could not be deleted.",
  },
} satisfies SettlementActionTarget;

export async function createReceiptAction(
  businessId: string,
  input: unknown,
  afterSave: "view" | "stay" = "view",
): Promise<ReceiptActionResult> {
  return createSettlementDocumentAction(RECEIPTS, businessId, input, afterSave, (userId, data) => createReceipt(businessId, userId, data));
}

export async function updateReceiptAction(businessId: string, receiptId: string, input: unknown): Promise<ReceiptActionResult> {
  return updateSettlementDocumentAction(RECEIPTS, businessId, receiptId, input, (userId, data) => updateReceipt(businessId, userId, receiptId, data));
}

export async function voidReceiptAction(businessId: string, receiptId: string): Promise<ActionResult> {
  return voidSettlementDocumentAction(RECEIPTS, businessId, receiptId, (userId) => voidReceipt(businessId, userId, receiptId));
}

export async function submitOrPostDraftReceiptAction(
  businessId: string,
  receiptId: string,
  intent: "post" | "submit_approval" = "post",
): Promise<ActionResult<{ documentStatus: string }>> {
  return submitOrPostDraftSettlementDocumentAction(RECEIPTS, businessId, receiptId, intent, (userId) =>
    submitOrPostDraftReceipt(businessId, userId, receiptId, intent));
}

export async function deleteDraftReceiptAction(businessId: string, receiptId: string): Promise<ActionResult> {
  return deleteDraftSettlementDocumentAction(RECEIPTS, businessId, (userId) => deleteDraftReceipt(businessId, userId, receiptId));
}

export async function batchVoidReceiptsAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  return batchSettlementDocumentAction(RECEIPTS, businessId, ids, ["overview"], (userId, id) => voidReceipt(businessId, userId, id));
}

export async function batchDeleteDraftReceiptsAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  return batchSettlementDocumentAction(RECEIPTS, businessId, ids, ["approvals"], (userId, id) => deleteDraftReceipt(businessId, userId, id));
}
