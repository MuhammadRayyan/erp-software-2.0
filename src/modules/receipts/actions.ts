"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { receiptInputSchema } from "./receipt-input";
import { createReceipt, voidReceipt, submitOrPostDraftReceipt, deleteDraftReceipt } from "./receipt-service";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import { getBusinessDb } from "@/core/db/business";
import type { ActionResult } from "@/lib/action-result";
import {
  APPROVALS_AND_OVERVIEW,
  actionErrorMessage,
  businessPath,
  documentUrl,
  revalidateBusinessDocument,
} from "@/modules/documents/engine/document-action-helpers";

export type ReceiptActionResult = {
  error?: string;
  fieldErrors?: Record<string, string[]>;
  /** Set when afterSave is "stay" (e.g. the Record Payment side sheet). */
  saved?: { id: string; number: string; documentStatus: string };
};

const SECTION = "sales/receipts";
/** The invoice list shows what each receipt settled. */
const INVOICES = "sales/invoices";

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
  // "stay" (the Record Payment sheet on an invoice) also refreshes every invoice page.
  revalidateBusinessDocument(businessId, SECTION, [], [
    INVOICES,
    ...APPROVALS_AND_OVERVIEW,
    ...(afterSave === "stay" ? [{ layout: INVOICES }] : []),
  ]);
  const notice = result.documentStatus === "pending_approval" ? "Receipt submitted for approval" : "Receipt posted";
  if (afterSave === "stay") {
    return { saved: { id: result.id, number: result.paymentNumber, documentStatus: result.documentStatus } };
  }
  const basePath = businessPath(businessId, SECTION);
  if (afterSave === "new") {
    redirect(documentUrl(`${basePath}/new`, { notice, fresh: Date.now() }));
  }
  redirect(documentUrl(`${basePath}/${result.id}`, { notice }));
}

export async function voidReceiptAction(businessId: string, receiptId: string): Promise<ActionResult> {
  const { user } = await requirePermission(businessId, "sales", "delete");
  try {
    voidReceipt(businessId, user.id, receiptId);
    // A cheque cleared into the receipt reopens.
    revalidateBusinessDocument(businessId, SECTION, [receiptId], [{ layout: "banking/pdcs" }]);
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
    revalidateBusinessDocument(businessId, SECTION, [receiptId], [INVOICES, ...APPROVALS_AND_OVERVIEW]);
    return { documentStatus: result.documentStatus };
  } catch (error) {
    return { error: actionErrorMessage(error, "The Receipt could not be submitted.") };
  }
}

export async function deleteDraftReceiptAction(businessId: string, receiptId: string): Promise<ActionResult> {
  const { user } = await requirePermission(businessId, "sales", "delete");
  try {
    deleteDraftReceipt(businessId, user.id, receiptId);
    revalidateBusinessDocument(businessId, SECTION, [], APPROVALS_AND_OVERVIEW);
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
  revalidateBusinessDocument(businessId, SECTION, [], ["overview"]);
  return result;
}

export async function batchDeleteDraftReceiptsAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "sales", "delete");
  const result = runBatch(ids, (id) => deleteDraftReceipt(businessId, user.id, id), documentNumber(businessId, user.id));
  revalidateBusinessDocument(businessId, SECTION, [], ["approvals"]);
  return result;
}
