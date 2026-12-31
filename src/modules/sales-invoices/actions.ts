"use server";

import { errorLinks, type DocumentLink } from "@/lib/document-links";
import { laterDateRefusal } from "@/modules/documents/engine/later-date";
import { openSaved } from "@/lib/open-saved";
import { COPIED_NOTICE, documentNotice } from "@/lib/saved-notice";
import { actionFieldErrors } from "@/lib/action-result";

import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";

import { redirect, RedirectType } from "next/navigation";
import { editAnswersSchema, editQuestionOf, type EditAnswers, type EditQuestion } from "@/modules/documents/edit-question";
import { correctWithCreditNote, withCreditNote } from "./correct-emailed";
import { z } from "zod";
import { requirePermission, requirePostDraftPermission, requireSavePermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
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
import { invoiceInputSchema } from "./invoice-input";
import {
  createInvoice,
  deleteInvoice,
  duplicateInvoice,
  getInvoice,
  postInvoice,
  updateInvoice,
  batchPostInvoices,
  batchVoidInvoices,
  batchDeleteInvoices,
  type InvoiceSaveIntent,
  type BatchActionResult,
} from "./invoice-service";

export type InvoiceActionResult = {
  error?: string;
  /** The documents the refusal names. */
  links?: DocumentLink[];
  fieldErrors?: Record<string, string[]>;
  documentStatus?: "draft" | "pending_approval" | "posted" | "void";
  /** The money of a cancelled original that posting put on it. */
  said?: string;
  /** Stopped because its order, quote or pro forma was used while the form was open. */
  meanwhile?: MadeMeanwhile<unknown, InvoicePartOf>;
  /** Nothing is saved yet: this has to be answered first. */
  question?: EditQuestion;
};

import { formatZodFieldErrors } from "@/lib/zod-errors";
import type { MadeMeanwhile } from "@/modules/documents/made-meanwhile";
import { stoppedEdit } from "@/modules/documents/engine/job-documents";
import { cleanPartChoice, type InvoicePartChoice, type InvoicePartOf, type InvoiceSourceIds } from "@/modules/documents/invoice-part";
import { salesInvoiceMeanwhile, salesInvoicePart } from "./invoice-start";
const customFieldValuesSchema = z.record(z.string(), z.string()).optional();

const SECTION = "sales/invoices";

/** The lines of another part of the order, quote or pro forma, for a form that is open. */
export async function salesInvoicePartAction(businessId: string, source: InvoiceSourceIds, choice: InvoicePartChoice) {
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    return { part: salesInvoicePart(businessId, user.id, source ?? {}, cleanPartChoice(choice)) };
  } catch (error) {
    return { error: actionErrorMessage(error, "The amount could not be worked out.") };
  }
}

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
    const dates = laterDateRefusal(businessId, user.id, "sales_invoices", null, parsed.data);
    if (dates) return dates;
    appliedCredit = Boolean(parsed.data.applyAvailableCredit);
    try {
      invoiceId = createInvoice(businessId, user.id, parsed.data, intent, parsedCustomFields.data);
    } catch (error) {
      const meanwhile = salesInvoiceMeanwhile(businessId, user.id, parsed.data, error);
      if (meanwhile) return meanwhile;
      throw error;
    }
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be saved. Your entries are still here."), fieldErrors: actionFieldErrors(error), links: errorLinks(error) };
  }
  const created = getInvoice(businessId, userId, invoiceId);
  const status = created?.invoice.documentStatus;
  const notice = documentNotice("Invoice", undefined, status, appliedCredit ? "posted, advance credit used" : "posted");
  revalidateBusinessDocument(businessId, SECTION, [invoiceId], APPROVALS_AND_OVERVIEW);
  const basePath = businessPath(businessId, SECTION);
  if (afterSave === "new") {
    redirect(documentUrl(`${basePath}/new`, { notice, fresh: Date.now() }));
  }
  return openSaved(businessId, { path: `${basePath}/${invoiceId}`, notice, created: true, params: afterSave === "email" && status === "posted" ? { composeEmail: 1 } : undefined });
}

export async function updateInvoiceAction(
  businessId: string,
  invoiceId: string,
  input: unknown,
  intent: InvoiceSaveIntent,
  customFieldValues?: unknown,
  answers: EditAnswers = {},
): Promise<InvoiceActionResult> {
  let userId: string;
  let before: string | undefined;
  let money: string | null = null;
  let corrected: ReturnType<typeof correctWithCreditNote> | null = null;
  const answered = editAnswersSchema.catch({}).parse(answers);
  try {
    const { user } = await requireSavePermission(businessId, "sales", invoiceId, intent);
    userId = user.id;
    const parsed = invoiceInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the invoice fields and line items.", fieldErrors: formatZodFieldErrors(parsed.error) };
    }
    const parsedCustomFields = customFieldValuesSchema.safeParse(customFieldValues);
    if (!parsedCustomFields.success) return { error: "Check the highlighted fields." };
    const dates = laterDateRefusal(businessId, user.id, "sales_invoices", invoiceId, parsed.data);
    if (dates) return dates;
    before = recordStatus(businessId, user.id, "sales_invoices", invoiceId);
    if (answered.emailed === "credit_note") corrected = correctWithCreditNote(businessId, user.id, invoiceId, parsed.data, parsedCustomFields.data);
    else money = updateInvoice(businessId, user.id, invoiceId, parsed.data, intent, parsedCustomFields.data, { ask: { answers: answered } }).money;
  } catch (error) {
    const question = editQuestionOf(error);
    if (question) return { question: withCreditNote(businessId, userId!, invoiceId, question) };
    const stopped = stoppedEdit(error);
    if (stopped) return stopped;
    return { error: actionErrorMessage(error, "The invoice could not be updated. Your entries are still here."), fieldErrors: actionFieldErrors(error), links: errorLinks(error) };
  }
  if (corrected) {
    revalidateBusinessDocument(businessId, SECTION, [invoiceId, corrected.copyId], ["sales/credit-notes", "sales/orders", { layout: "customers" }, ...APPROVALS_AND_OVERVIEW]);
    redirect(documentUrl(`${businessPath(businessId, SECTION)}/${corrected.copyId}`, { notice: `${corrected.noteNumber} issued. ${corrected.stays ? `${corrected.stays}. ` : ""}Check the corrected invoice and post it` }), RedirectType.replace);
  }
  const updated = getInvoice(businessId, userId, invoiceId);
  const taken = before === "posted" ? null : putOnCopyText(getBusinessDb(businessId, userId).sqlite, "customer", invoiceId);
  const notice = documentNotice("Invoice", before, updated?.invoice.documentStatus, taken ? `posted. ${taken}` : "posted", money ?? "");
  revalidateBusinessDocument(businessId, SECTION, [invoiceId], [...APPROVALS_AND_OVERVIEW, "sales/receipts", { layout: "customers" }]);
  // The customer still has the earlier version: its email window opens, wherever the form was opened from.
  if (answered.emailed === "change") redirect(documentUrl(`${businessPath(businessId, SECTION)}/${invoiceId}`, { notice, composeEmail: 1 }), RedirectType.replace);
  return openSaved(businessId, { path: `${businessPath(businessId, SECTION)}/${invoiceId}`, notice });
}

export async function postInvoiceAction(
  businessId: string,
  invoiceId: string,
  intent: "post" | "submit_approval" = "post",
): Promise<InvoiceActionResult> {
  try {
    const { user } = await requirePostDraftPermission(businessId, "sales", intent);
    const documentStatus = postInvoice(businessId, user.id, invoiceId, intent);
    revalidateBusinessDocument(businessId, SECTION, [invoiceId], APPROVALS_AND_OVERVIEW);
    return { documentStatus, said: documentStatus === "posted" ? putOnCopyText(getBusinessDb(businessId, user.id).sqlite, "customer", invoiceId) ?? undefined : undefined };
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be posted.") };
  }
}

export async function deleteInvoiceAction(businessId: string, invoiceId: string) {
  try {
    const { user } = await requireDeleteDraftPermission(businessId, "sales", invoiceId);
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
  redirect(documentUrl(`${businessPath(businessId, SECTION)}/${duplicateId}/edit`, { notice: COPIED_NOTICE }));
}

export async function batchPostInvoicesAction(
  businessId: string,
  invoiceIds: string[],
  intent: "post" | "submit_approval" = "post",
): Promise<BatchActionResult> {
  const { user } = await requirePostDraftPermission(businessId, "sales", intent);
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
