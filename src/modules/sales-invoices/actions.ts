"use server";

import { actionFieldErrors } from "@/lib/action-result";

import { cancelInvoiceWithCreditNote } from "@/modules/sales-credit-notes/credit-note-service";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";
import { reissueInvoice } from "./reissue-service";

import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePermission, requireSavePermission } from "@/core/permissions/require-module";
import {
  APPROVALS_AND_OVERVIEW,
  actionErrorMessage,
  businessPath,
  documentUrl,
  revalidateBusinessDocument,
  savedDocumentNotice,
} from "@/modules/documents/engine/document-action-helpers";
import { invoiceInputSchema } from "./invoice-input";
import {
  createInvoice,
  deleteInvoice,
  duplicateInvoice,
  getInvoice,
  postInvoice,
  updateInvoice,
  voidInvoice,
  batchPostInvoices,
  batchVoidInvoices,
  batchDeleteInvoices,
  type InvoiceSaveIntent,
  type BatchActionResult,
} from "./invoice-service";

export type InvoiceActionResult = {
  error?: string;
  fieldErrors?: Record<string, string[]>;
  documentStatus?: "draft" | "pending_approval" | "posted" | "void";
};

import { formatZodFieldErrors } from "@/lib/zod-errors";
const customFieldValuesSchema = z.record(z.string(), z.string()).optional();

const SECTION = "sales/invoices";

export async function createInvoiceAction(
  businessId: string,
  input: unknown,
  intent: InvoiceSaveIntent,
  customFieldValues?: unknown,
  afterSave: "view" | "new" | "email" = "view",
): Promise<InvoiceActionResult> {
  let userId: string;
  let invoiceId: string;
  let appliedCredit: boolean;
  try {
    const { user } = await requireSavePermission(businessId, "sales", undefined, intent);
    userId = user.id;
    const parsed = invoiceInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the invoice fields and line items.", fieldErrors: formatZodFieldErrors(parsed.error) };
    }
    const parsedCustomFields = customFieldValuesSchema.safeParse(customFieldValues);
    if (!parsedCustomFields.success) return { error: "Check the highlighted fields." };
    appliedCredit = Boolean(parsed.data.applyAvailableCredit);
    invoiceId = createInvoice(businessId, user.id, parsed.data, intent, parsedCustomFields.data);
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be saved. Your entries are still here."), fieldErrors: actionFieldErrors(error) };
  }
  const created = getInvoice(businessId, userId, invoiceId);
  const status = created?.invoice.documentStatus;
  const notice = savedDocumentNotice(status, {
    posted: appliedCredit ? "Invoice posted & advance credit applied" : "Invoice posted",
    draft: "Draft saved",
  });
  revalidateBusinessDocument(businessId, SECTION, [invoiceId], APPROVALS_AND_OVERVIEW);
  const basePath = businessPath(businessId, SECTION);
  if (afterSave === "new") {
    redirect(documentUrl(`${basePath}/new`, { notice, fresh: Date.now() }));
  }
  if (afterSave === "email" && status === "posted") {
    redirect(documentUrl(`${basePath}/${invoiceId}`, { composeEmail: 1, notice }));
  }
  redirect(documentUrl(`${basePath}/${invoiceId}`, { notice }));
}

export async function updateInvoiceAction(
  businessId: string,
  invoiceId: string,
  input: unknown,
  intent: InvoiceSaveIntent,
  customFieldValues?: unknown,
): Promise<InvoiceActionResult> {
  let userId: string;
  try {
    const { user } = await requireSavePermission(businessId, "sales", invoiceId, intent);
    userId = user.id;
    const parsed = invoiceInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the invoice fields and line items.", fieldErrors: formatZodFieldErrors(parsed.error) };
    }
    const parsedCustomFields = customFieldValuesSchema.safeParse(customFieldValues);
    if (!parsedCustomFields.success) return { error: "Check the highlighted fields." };
    updateInvoice(businessId, user.id, invoiceId, parsed.data, intent, parsedCustomFields.data);
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be updated. Your entries are still here."), fieldErrors: actionFieldErrors(error) };
  }
  const updated = getInvoice(businessId, userId, invoiceId);
  const notice = savedDocumentNotice(updated?.invoice.documentStatus, { posted: "Invoice posting updated", draft: "Draft updated" });
  revalidateBusinessDocument(businessId, SECTION, [invoiceId], APPROVALS_AND_OVERVIEW);
  redirect(documentUrl(`${businessPath(businessId, SECTION)}/${invoiceId}`, { notice }));
}

export async function postInvoiceAction(
  businessId: string,
  invoiceId: string,
  intent: "post" | "submit_approval" = "post",
): Promise<InvoiceActionResult> {
  try {
    const { user, access } = await requirePermission(businessId, "sales", "edit");
    if (intent !== "submit_approval" && !access.requiresApproval) {
      await requirePermission(businessId, "sales", "post");
    }
    const documentStatus = postInvoice(businessId, user.id, invoiceId, intent);
    revalidateBusinessDocument(businessId, SECTION, [invoiceId], APPROVALS_AND_OVERVIEW);
    return { documentStatus };
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be posted.") };
  }
}

export async function deleteInvoiceAction(businessId: string, invoiceId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "delete");
    deleteInvoice(businessId, user.id, invoiceId);
    revalidateBusinessDocument(businessId, SECTION);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be deleted.") };
  }
}

export async function duplicateInvoiceAction(businessId: string, invoiceId: string) {
  let userId: string;
  let duplicateId: string;
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    userId = user.id;
    duplicateId = duplicateInvoice(businessId, user.id, invoiceId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be duplicated.") };
  }
  revalidateBusinessDocument(businessId, SECTION, [duplicateId]);
  copyDocumentTemplate(businessId, userId, "sales-invoice", invoiceId, duplicateId);
  copyHeaderCustomFields(businessId, userId, "sales-invoice", invoiceId, duplicateId);
  redirect(documentUrl(`${businessPath(businessId, SECTION)}/${duplicateId}`, { notice: "Invoice duplicated as draft" }));
}

export async function voidInvoiceAction(businessId: string, invoiceId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "delete");
    voidInvoice(businessId, user.id, invoiceId);
    // The list is revalidated too (it shows the voided status).
    revalidateBusinessDocument(businessId, SECTION, [invoiceId]);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be voided.") };
  }
}

export async function cancelInvoiceWithCreditNoteAction(businessId: string, invoiceId: string): Promise<{ error?: string; creditNoteId?: string }> {
  try {
    const { user } = await requirePermission(businessId, "sales", "post");
    const creditNoteId = cancelInvoiceWithCreditNote(businessId, user.id, invoiceId);
    revalidateBusinessDocument(businessId, SECTION, [invoiceId], ["sales/credit-notes"]);
    return { creditNoteId };
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be cancelled.") };
  }
}

const reissueReasonSchema = z.string().trim().min(1, "Enter why the invoice is re-issued.").max(300);

/** Cancels a posted invoice (void, else full credit note) and opens its draft replacement. */
export async function reissueInvoiceAction(businessId: string, invoiceId: string, reason: string) {
  let newInvoiceId: string;
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    const parsedReason = reissueReasonSchema.safeParse(reason);
    if (!parsedReason.success) return { error: parsedReason.error.issues[0]?.message ?? "Enter a reason." };
    ({ newInvoiceId } = reissueInvoice(businessId, user.id, invoiceId, parsedReason.data));
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be re-issued.") };
  }
  revalidateBusinessDocument(businessId, SECTION, [invoiceId, newInvoiceId], ["sales/credit-notes", "sales/orders", "sales/quotes"]);
  redirect(documentUrl(`${businessPath(businessId, SECTION)}/${newInvoiceId}`, { notice: "Replacement saved as draft" }));
}

export async function batchPostInvoicesAction(
  businessId: string,
  invoiceIds: string[],
  intent: "post" | "submit_approval" = "post",
): Promise<BatchActionResult> {
  const { user, access } = await requirePermission(businessId, "sales", "edit");
  if (intent !== "submit_approval" && !access.requiresApproval) {
    await requirePermission(businessId, "sales", "post");
  }
  const result = batchPostInvoices(businessId, user.id, invoiceIds, intent);
  revalidateBusinessDocument(businessId, SECTION, [], APPROVALS_AND_OVERVIEW);
  return result;
}

export async function batchVoidInvoicesAction(businessId: string, invoiceIds: string[]): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "sales", "delete");
  const result = batchVoidInvoices(businessId, user.id, invoiceIds);
  revalidateBusinessDocument(businessId, SECTION);
  return result;
}

export async function batchDeleteInvoicesAction(businessId: string, invoiceIds: string[]): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "sales", "delete");
  const result = batchDeleteInvoices(businessId, user.id, invoiceIds);
  revalidateBusinessDocument(businessId, SECTION);
  return result;
}
