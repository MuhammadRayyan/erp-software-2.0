"use server";

import { errorLinks, type DocumentLink } from "@/lib/document-links";
import { laterDateRefusal } from "@/modules/documents/engine/later-date";
import { openSaved, savedAnswer, type SavedAnswer } from "@/lib/open-saved";
import { COPIED_NOTICE, documentNotice } from "@/lib/saved-notice";
import { actionFieldErrors } from "@/lib/action-result";

import { redirect } from "next/navigation";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";
import { requireSavePermission, requirePermission, requirePostDraftPermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
import {
  APPROVALS_AND_OVERVIEW,
  actionErrorMessage,
  businessPath,
  documentUrl,
  revalidateBusinessDocument,
  recordStatus,
} from "@/modules/documents/engine/document-action-helpers";
import { getBusinessDb } from "@/core/db/business";
import { putOnCopyText } from "@/modules/settlement/copy-credit";
import { purchaseInvoiceInputSchema } from "./purchase-invoice-input";
import {
  deletePurchaseInvoice,
  duplicatePurchaseInvoice,
  getPurchaseInvoice,
  postPurchaseInvoiceDoc,
  savePurchaseInvoice,
  batchPostPurchaseInvoices,
  batchVoidPurchaseInvoices,
  batchDeletePurchaseInvoices,
  type PurchaseInvoiceIntent,
  type BatchPurchaseActionResult,
} from "./purchase-invoice-service";

import { formatZodFieldErrors } from "@/lib/zod-errors";
import { editAnswersSchema, editQuestionOf, type EditAnswers, type EditQuestion } from "@/modules/documents/edit-question";
import type { MadeMeanwhile } from "@/modules/documents/made-meanwhile";
import { stoppedEdit } from "@/modules/documents/engine/job-documents";
import { cleanPartChoice, type InvoicePartChoice, type InvoicePartOf, type InvoiceSourceIds } from "@/modules/documents/invoice-part";
import { purchaseInvoiceMeanwhile, purchaseInvoicePart } from "./bill-start";

export type PurchaseInvoiceActionResult = { error?: string; saved?: SavedAnswer; links?: DocumentLink[]; fieldErrors?: Record<string, string[]>; /** Stopped because its order or pro forma was used while the form was open. */ meanwhile?: MadeMeanwhile<unknown, InvoicePartOf>; /** Nothing is saved yet: this has to be answered first. */ question?: EditQuestion };

const SECTION = "purchases/invoices";

/** The lines of another part of the order or pro forma, for a form that is open. */
export async function purchaseInvoicePartAction(businessId: string, source: InvoiceSourceIds, choice: InvoicePartChoice) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    return { part: purchaseInvoicePart(businessId, user.id, source ?? {}, cleanPartChoice(choice)) };
  } catch (error) {
    return { error: actionErrorMessage(error, "The amount could not be worked out.") };
  }
}

export async function savePurchaseInvoiceAction(
  businessId: string,
  invoiceId: string | null,
  input: unknown,
  intent: PurchaseInvoiceIntent,
  /** "answer": the form stores its files with the new invoice before it opens the next page. */
  afterSave: "view" | "new" | "answer" = "view",
  answers: EditAnswers = {},
): Promise<PurchaseInvoiceActionResult> {
  let userId: string;
  let id: string;
  let appliedPrepayment: boolean;
  let before: string | undefined;
  let money = "";
  try {
    const { user } = await requireSavePermission(businessId, "purchases", invoiceId, intent);
    userId = user.id;
    const parsed = purchaseInvoiceInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the purchase invoice fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    const dates = laterDateRefusal(businessId, user.id, "purchase_invoices", invoiceId, parsed.data);
    if (dates) return dates;
    appliedPrepayment = Boolean(parsed.data.applyAvailablePrepayment);
    before = recordStatus(businessId, user.id, "purchase_invoices", invoiceId);
    try {
      id = savePurchaseInvoice(businessId, user.id, parsed.data, intent, invoiceId ?? undefined, { ask: { answers: editAnswersSchema.parse(answers), said: (text) => { money = text; } } });
    } catch (error) {
      const question = editQuestionOf(error);
      if (question) return { question };
      const meanwhile = invoiceId ? stoppedEdit(error) : purchaseInvoiceMeanwhile(businessId, user.id, parsed.data, error);
      if (meanwhile) return meanwhile;
      throw error;
    }
  } catch (error) { return { error: actionErrorMessage(error, "The purchase invoice could not be saved."), fieldErrors: actionFieldErrors(error), links: errorLinks(error) }; }
  const saved = getPurchaseInvoice(businessId, userId, id);
  const taken = before === "posted" ? null : putOnCopyText(getBusinessDb(businessId, userId).sqlite, "supplier", id);
  const notice = documentNotice("Purchase invoice", before, saved?.invoice.documentStatus, taken ? `posted. ${taken}` : appliedPrepayment ? "posted, prepayment used" : "posted", money);
  revalidateBusinessDocument(businessId, SECTION, [id], [...APPROVALS_AND_OVERVIEW, "purchases/payments", { layout: "suppliers" }]);
  const basePath = businessPath(businessId, SECTION);
  if (!invoiceId && afterSave === "new") {
    redirect(documentUrl(`${basePath}/new`, { notice, fresh: Date.now() }));
  }
  const target = { path: `${basePath}/${id}`, notice, created: !invoiceId };
  return afterSave === "answer" ? { saved: await savedAnswer(businessId, id, target) } : openSaved(businessId, target);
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
  redirect(documentUrl(`${businessPath(businessId, SECTION)}/${id}/edit`, { notice: COPIED_NOTICE }));
}

export async function deletePurchaseInvoiceAction(businessId: string, invoiceId: string) {
  try {
    const { user } = await requireDeleteDraftPermission(businessId, "purchases", invoiceId);
    deletePurchaseInvoice(businessId, user.id, invoiceId);
    revalidateBusinessDocument(businessId, SECTION);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase invoice could not be deleted.") };
  }
}

export async function postPurchaseInvoiceAction(
  businessId: string,
  invoiceId: string,
  intent: "post" | "submit_approval" = "post",
  answers: EditAnswers = {},
): Promise<{ error?: string; question?: EditQuestion; documentStatus?: "draft" | "pending_approval" | "posted" | "void"; /** The money of a cancelled original that posting put on it. */ said?: string }> {
  try {
    const { user } = await requirePostDraftPermission(businessId, "purchases", intent);
    const documentStatus = postPurchaseInvoiceDoc(businessId, user.id, invoiceId, intent, { answers: editAnswersSchema.parse(answers) });
    revalidateBusinessDocument(businessId, SECTION, [invoiceId], APPROVALS_AND_OVERVIEW);
    return { documentStatus, said: documentStatus === "posted" ? putOnCopyText(getBusinessDb(businessId, user.id).sqlite, "supplier", invoiceId) ?? undefined : undefined };
  } catch (error) {
    const question = editQuestionOf(error);
    if (question) return { question };
    return { error: actionErrorMessage(error, "The purchase invoice could not be posted.") };
  }
}

export async function batchPostPurchaseInvoicesAction(
  businessId: string,
  invoiceIds: string[],
  intent: "post" | "submit_approval" = "post",
): Promise<BatchPurchaseActionResult> {
  const { user } = await requirePostDraftPermission(businessId, "purchases", intent);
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
