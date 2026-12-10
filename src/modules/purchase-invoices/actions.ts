"use server";

import { actionFieldErrors } from "@/lib/action-result";

import { redirect } from "next/navigation";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";
import { requireSavePermission, requirePermission } from "@/core/permissions/require-module";
import {
  APPROVALS_AND_OVERVIEW,
  actionErrorMessage,
  businessPath,
  documentUrl,
  revalidateBusinessDocument,
  savedDocumentNotice,
} from "@/modules/documents/engine/document-action-helpers";
import { purchaseInvoiceInputSchema } from "./purchase-invoice-input";
import {
  deletePurchaseInvoice,
  duplicatePurchaseInvoice,
  getPurchaseInvoice,
  postPurchaseInvoiceDoc,
  savePurchaseInvoice,
  voidPurchaseInvoice,
  batchPostPurchaseInvoices,
  batchVoidPurchaseInvoices,
  batchDeletePurchaseInvoices,
  type PurchaseInvoiceIntent,
  type BatchPurchaseActionResult,
} from "./purchase-invoice-service";

import { formatZodFieldErrors } from "@/lib/zod-errors";

export type PurchaseInvoiceActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

const SECTION = "purchases/invoices";

export async function savePurchaseInvoiceAction(
  businessId: string,
  invoiceId: string | null,
  input: unknown,
  intent: PurchaseInvoiceIntent,
  afterSave: "view" | "new" = "view",
): Promise<PurchaseInvoiceActionResult> {
  let userId: string;
  let id: string;
  let appliedPrepayment: boolean;
  try {
    const { user } = await requireSavePermission(businessId, "purchases", invoiceId, intent);
    userId = user.id;
    const parsed = purchaseInvoiceInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the purchase invoice fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    appliedPrepayment = Boolean(parsed.data.applyAvailablePrepayment);
    id = savePurchaseInvoice(businessId, user.id, parsed.data, intent, invoiceId ?? undefined);
  } catch (error) { return { error: actionErrorMessage(error, "The purchase invoice could not be saved."), fieldErrors: actionFieldErrors(error) }; }
  const saved = getPurchaseInvoice(businessId, userId, id);
  const notice = savedDocumentNotice(saved?.invoice.documentStatus, {
    posted: appliedPrepayment ? "Purchase invoice posted & prepayment applied" : "Purchase invoice posted",
    draft: "Draft saved",
  });
  revalidateBusinessDocument(businessId, SECTION, [id], APPROVALS_AND_OVERVIEW);
  const basePath = businessPath(businessId, SECTION);
  if (!invoiceId && afterSave === "new") {
    redirect(documentUrl(`${basePath}/new`, { notice, fresh: Date.now() }));
  }
  redirect(documentUrl(`${basePath}/${id}`, { notice }));
}

export async function duplicatePurchaseInvoiceAction(businessId: string, invoiceId: string) {
  let userId: string;
  let id: string;
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    userId = user.id;
    id = duplicatePurchaseInvoice(businessId, user.id, invoiceId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase invoice could not be duplicated.") };
  }
  revalidateBusinessDocument(businessId, SECTION, [id]);
  copyDocumentTemplate(businessId, userId, "purchase-invoice", invoiceId, id);
  copyHeaderCustomFields(businessId, userId, "purchase-invoice", invoiceId, id);
  redirect(documentUrl(`${businessPath(businessId, SECTION)}/${id}`, { notice: "Purchase invoice duplicated as draft" }));
}

export async function deletePurchaseInvoiceAction(businessId: string, invoiceId: string) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "delete");
    deletePurchaseInvoice(businessId, user.id, invoiceId);
    revalidateBusinessDocument(businessId, SECTION);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase invoice could not be deleted.") };
  }
}

export async function voidPurchaseInvoiceAction(businessId: string, invoiceId: string) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "delete");
    voidPurchaseInvoice(businessId, user.id, invoiceId);
    // The list is revalidated too (it shows the voided status).
    revalidateBusinessDocument(businessId, SECTION, [invoiceId]);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase invoice could not be voided.") };
  }
}

export async function postPurchaseInvoiceAction(
  businessId: string,
  invoiceId: string,
  intent: "post" | "submit_approval" = "post",
): Promise<{ error?: string; documentStatus?: "draft" | "pending_approval" | "posted" | "void" }> {
  try {
    const { user, access } = await requirePermission(businessId, "purchases", "edit");
    if (intent !== "submit_approval" && !access.requiresApproval) {
      await requirePermission(businessId, "purchases", "post");
    }
    const documentStatus = postPurchaseInvoiceDoc(businessId, user.id, invoiceId, intent);
    revalidateBusinessDocument(businessId, SECTION, [invoiceId], APPROVALS_AND_OVERVIEW);
    return { documentStatus };
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase bill could not be posted.") };
  }
}

export async function batchPostPurchaseInvoicesAction(
  businessId: string,
  invoiceIds: string[],
  intent: "post" | "submit_approval" = "post",
): Promise<BatchPurchaseActionResult> {
  const { user, access } = await requirePermission(businessId, "purchases", "edit");
  if (intent !== "submit_approval" && !access.requiresApproval) {
    await requirePermission(businessId, "purchases", "post");
  }
  const result = batchPostPurchaseInvoices(businessId, user.id, invoiceIds, intent);
  revalidateBusinessDocument(businessId, SECTION, [], APPROVALS_AND_OVERVIEW);
  return result;
}

export async function batchVoidPurchaseInvoicesAction(businessId: string, invoiceIds: string[]): Promise<BatchPurchaseActionResult> {
  const { user } = await requirePermission(businessId, "purchases", "delete");
  const result = batchVoidPurchaseInvoices(businessId, user.id, invoiceIds);
  revalidateBusinessDocument(businessId, SECTION);
  return result;
}

export async function batchDeletePurchaseInvoicesAction(businessId: string, invoiceIds: string[]): Promise<BatchPurchaseActionResult> {
  const { user } = await requirePermission(businessId, "purchases", "delete");
  const result = batchDeletePurchaseInvoices(businessId, user.id, invoiceIds);
  revalidateBusinessDocument(businessId, SECTION);
  return result;
}
