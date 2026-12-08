"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { receiptInputSchema } from "./receipt-input";
import { createReceipt, voidReceipt, submitOrPostDraftReceipt, deleteDraftReceipt } from "./receipt-service";
import { revalidatePath } from "next/cache";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import { getBusinessDb } from "@/core/db/business";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";

export type ReceiptActionResult = {
  error?: string;
  fieldErrors?: Record<string, string[]>;
  /** Set when afterSave is "stay" (e.g. the Record Payment side sheet). */
  saved?: { id: string; number: string; documentStatus: string };
};

export async function createReceiptAction(
  businessId: string,
  input: unknown,
  afterSave: "view" | "new" | "stay" = "view",
): Promise<ReceiptActionResult> {
  const { user } = await requirePermission(businessId, "sales", "create");
  const parsed = receiptInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error: "Check the receipt fields.",
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    };
  }
  let result: ReturnType<typeof createReceipt>;
  try {
    result = createReceipt(businessId, user.id, parsed.data);
  } catch (error) {
    return { error: actionErrorMessage(error, "The receipt could not be posted.") };
  }
  revalidatePath(`/b/${businessId}/sales/receipts`);
  revalidatePath(`/b/${businessId}/sales/invoices`);
  revalidatePath(`/b/${businessId}/approvals`);
  revalidatePath(`/b/${businessId}/overview`);
  const notice = result.documentStatus === "pending_approval" ? "Receipt submitted for approval" : "Receipt posted";
  if (afterSave === "stay") {
    revalidatePath(`/b/${businessId}/sales/invoices`, "layout");
    return { saved: { id: result.id, number: result.paymentNumber, documentStatus: result.documentStatus } };
  }
  if (afterSave === "new") {
    redirect(`/b/${businessId}/sales/receipts/new?notice=${encodeURIComponent(notice)}&fresh=${Date.now()}`);
  }
  redirect(`/b/${businessId}/sales/receipts/${result.id}?notice=${encodeURIComponent(notice)}`);
}

export async function voidReceiptAction(businessId: string, receiptId: string): Promise<ActionResult> {
  const { user } = await requirePermission(businessId, "sales", "delete");
  try {
    voidReceipt(businessId, user.id, receiptId);
    revalidatePath(`/b/${businessId}/sales/receipts`);
    revalidatePath(`/b/${businessId}/sales/receipts/${receiptId}`);
    revalidatePath(`/b/${businessId}/banking/pdcs`, "layout"); // a cheque cleared into it reopens
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The Receipt could not be reversed.") };
  }
}

export async function submitOrPostDraftReceiptAction(
  businessId: string,
  receiptId: string,
  intent: "post" | "submit_approval" = "post",
): Promise<ActionResult<{ documentStatus: string }>> {
  const { user, access } = await requirePermission(businessId, "sales", "edit");
  if (intent !== "submit_approval" && !access.requiresApproval) {
    await requirePermission(businessId, "sales", "post");
  }
  try {
    const result = submitOrPostDraftReceipt(businessId, user.id, receiptId, intent);
    revalidatePath(`/b/${businessId}/sales/receipts`);
    revalidatePath(`/b/${businessId}/sales/receipts/${receiptId}`);
    revalidatePath(`/b/${businessId}/sales/invoices`);
    revalidatePath(`/b/${businessId}/approvals`);
    revalidatePath(`/b/${businessId}/overview`);
    return { documentStatus: result.documentStatus };
  } catch (error) {
    return { error: actionErrorMessage(error, "The Receipt could not be submitted.") };
  }
}

export async function deleteDraftReceiptAction(businessId: string, receiptId: string): Promise<ActionResult> {
  const { user } = await requirePermission(businessId, "sales", "delete");
  try {
    deleteDraftReceipt(businessId, user.id, receiptId);
    revalidatePath(`/b/${businessId}/sales/receipts`);
    revalidatePath(`/b/${businessId}/approvals`);
    revalidatePath(`/b/${businessId}/overview`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The draft receipt could not be deleted.") };
  }
}

function documentNumber(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const query = sqlite.prepare("SELECT receipt_number AS n FROM receipts WHERE id = ?");
  return (id: string) => (query.get(id) as { n: string } | undefined)?.n;
}

export async function batchVoidReceiptsAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "sales", "delete");
  const result = runBatch(ids, (id) => voidReceipt(businessId, user.id, id), documentNumber(businessId, user.id));
  revalidatePath(`/b/${businessId}/sales/receipts`);
  revalidatePath(`/b/${businessId}/overview`);
  return result;
}

export async function batchDeleteDraftReceiptsAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "sales", "delete");
  const result = runBatch(ids, (id) => deleteDraftReceipt(businessId, user.id, id), documentNumber(businessId, user.id));
  revalidatePath(`/b/${businessId}/sales/receipts`);
  revalidatePath(`/b/${businessId}/approvals`);
  return result;
}
