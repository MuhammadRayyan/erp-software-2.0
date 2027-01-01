"use server";

import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/lib/action-result";
import { getOpenBillOptions } from "./supplier-payment-form-data";
import { supplierPaymentInputSchema } from "./supplier-payment-input";
import { createSupplierPayment, updateSupplierPayment, submitOrPostDraftSupplierPayment, deleteDraftSupplierPayment } from "./supplier-payment-service";
import type { BatchActionResult } from "@/modules/shared/batch";
import type { ActionResult } from "@/lib/action-result";
import { batchSettlementDocumentAction, createSettlementDocumentAction, deleteDraftSettlementDocumentAction, submitOrPostDraftSettlementDocumentAction, updateSettlementDocumentAction, type SettlementActionResult, type SettlementActionTarget } from "@/modules/settlement/settlement-document-action-helpers";

export type SupplierPaymentActionResult = SettlementActionResult;

const PAYMENTS = {
  module: "purchases",
  section: "purchases/payments",
  /** The purchase invoice list shows what each payment settled. */
  invoices: "purchases/invoices",
  schema: supplierPaymentInputSchema,
  source: "supplier_payment",
  table: "supplier_payments",
  numberColumn: "payment_number",
  messages: {
    invalidInput: "Check the payment fields.",
    submittedNotice: "Payment submitted for approval",
    postedNotice: "Payment posted",
    updateFailed: "The payment could not be updated.",
    createFailed: "The payment could not be posted.",
    voidFailed: "The payment could not be cancelled.",
    submitFailed: "The payment could not be submitted.",
    deleteFailed: "The draft payment could not be deleted.",
  },
} satisfies SettlementActionTarget;

export async function createSupplierPaymentAction(
  businessId: string,
  input: unknown,
  afterSave: "view" | "stay" = "view",
): Promise<SupplierPaymentActionResult> {
  return createSettlementDocumentAction(PAYMENTS, businessId, input, afterSave, (userId, data) => createSupplierPayment(businessId, userId, data));
}

export async function updateSupplierPaymentAction(businessId: string, paymentId: string, input: unknown): Promise<SupplierPaymentActionResult> {
  return updateSettlementDocumentAction(PAYMENTS, businessId, paymentId, input, (userId, data) => updateSupplierPayment(businessId, userId, paymentId, data));
}

export async function submitOrPostDraftSupplierPaymentAction(
  businessId: string,
  paymentId: string,
  intent: "post" | "submit_approval" = "post",
): Promise<ActionResult<{ documentStatus: string }>> {
  return submitOrPostDraftSettlementDocumentAction(PAYMENTS, businessId, paymentId, intent, (userId) =>
    submitOrPostDraftSupplierPayment(businessId, userId, paymentId, intent));
}

export async function deleteDraftSupplierPaymentAction(businessId: string, paymentId: string): Promise<ActionResult> {
  return deleteDraftSettlementDocumentAction(PAYMENTS, businessId, paymentId, (userId) => deleteDraftSupplierPayment(businessId, userId, paymentId));
}

export async function batchDeleteDraftSupplierPaymentsAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  return batchSettlementDocumentAction(PAYMENTS, businessId, ids, ["approvals"], (userId, id) => deleteDraftSupplierPayment(businessId, userId, id));
}

/** Open purchase invoices of a supplier, for the form when another one is chosen. */
export async function openBillsAction(businessId: string, partyId: string): Promise<{ invoices?: ReturnType<typeof getOpenBillOptions>; error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "purchases", "view");
    return { invoices: getOpenBillOptions(businessId, user.id, String(partyId)) };
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase invoices could not be read.") };
  }
}
