"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { supplierPaymentInputSchema } from "./supplier-payment-input";
import { createSupplierPayment, voidSupplierPayment, submitOrPostDraftSupplierPayment, deleteDraftSupplierPayment } from "./supplier-payment-service";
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

export type SupplierPaymentActionResult = {
  error?: string;
  fieldErrors?: Record<string, string[]>;
  /** Set when afterSave is "stay" (e.g. the Record Payment side sheet). */
  saved?: { id: string; number: string; documentStatus: string };
};

const SECTION = "purchases/payments";
/** The purchase invoice list shows what each payment settled. */
const INVOICES = "purchases/invoices";

export async function createSupplierPaymentAction(
  businessId: string,
  input: unknown,
  afterSave: "view" | "new" | "stay" = "view",
): Promise<SupplierPaymentActionResult> {
  const { user } = await requirePermission(businessId, "purchases", "create");
  const parsed = supplierPaymentInputSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Check the payment fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
  }
  let result: ReturnType<typeof createSupplierPayment>;
  try {
    result = createSupplierPayment(businessId, user.id, parsed.data);
  } catch (error) {
    return { error: actionErrorMessage(error, "The supplier payment could not be posted.") };
  }
  // "stay" (the Record Payment sheet on a purchase invoice) also refreshes every purchase invoice page.
  revalidateBusinessDocument(businessId, SECTION, [], [
    INVOICES,
    ...APPROVALS_AND_OVERVIEW,
    ...(afterSave === "stay" ? [{ layout: INVOICES }] : []),
  ]);
  const notice = result.documentStatus === "pending_approval" ? "Payment submitted for approval" : "Supplier payment posted";
  if (afterSave === "stay") {
    return { saved: { id: result.id, number: result.paymentNumber, documentStatus: result.documentStatus } };
  }
  const basePath = businessPath(businessId, SECTION);
  if (afterSave === "new") {
    redirect(documentUrl(`${basePath}/new`, { notice, fresh: Date.now() }));
  }
  redirect(documentUrl(`${basePath}/${result.id}`, { notice }));
}

export async function voidSupplierPaymentAction(businessId: string, paymentId: string): Promise<ActionResult> {
  const { user } = await requirePermission(businessId, "purchases", "delete");
  try {
    voidSupplierPayment(businessId, user.id, paymentId);
    // A cheque cleared into the payment reopens.
    revalidateBusinessDocument(businessId, SECTION, [paymentId], [{ layout: "banking/pdcs" }]);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The Supplier Payment could not be reversed.") };
  }
}

export async function submitOrPostDraftSupplierPaymentAction(
  businessId: string,
  paymentId: string,
  intent: "post" | "submit_approval" = "post",
): Promise<ActionResult<{ documentStatus: string }>> {
  const { user, access } = await requirePermission(businessId, "purchases", "edit");
  if (intent !== "submit_approval" && !access.requiresApproval) {
    await requirePermission(businessId, "purchases", "post");
  }
  try {
    const result = submitOrPostDraftSupplierPayment(businessId, user.id, paymentId, intent);
    revalidateBusinessDocument(businessId, SECTION, [paymentId], [INVOICES, ...APPROVALS_AND_OVERVIEW]);
    return { documentStatus: result.documentStatus };
  } catch (error) {
    return { error: actionErrorMessage(error, "The Supplier Payment could not be submitted.") };
  }
}

export async function deleteDraftSupplierPaymentAction(businessId: string, paymentId: string): Promise<ActionResult> {
  const { user } = await requirePermission(businessId, "purchases", "delete");
  try {
    deleteDraftSupplierPayment(businessId, user.id, paymentId);
    revalidateBusinessDocument(businessId, SECTION, [], APPROVALS_AND_OVERVIEW);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The draft supplier payment could not be deleted.") };
  }
}

function documentNumber(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const query = sqlite.prepare("SELECT payment_number AS n FROM supplier_payments WHERE id = ?");
  return (id: string) => (query.get(id) as { n: string } | undefined)?.n;
}

export async function batchVoidSupplierPaymentsAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "purchases", "delete");
  const result = runBatch(ids, (id) => voidSupplierPayment(businessId, user.id, id), documentNumber(businessId, user.id));
  revalidateBusinessDocument(businessId, SECTION, [], ["overview"]);
  return result;
}

export async function batchDeleteDraftSupplierPaymentsAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "purchases", "delete");
  const result = runBatch(ids, (id) => deleteDraftSupplierPayment(businessId, user.id, id), documentNumber(businessId, user.id));
  revalidateBusinessDocument(businessId, SECTION, [], ["approvals"]);
  return result;
}
