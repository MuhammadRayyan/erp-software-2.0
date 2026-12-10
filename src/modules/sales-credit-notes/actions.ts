"use server";

import { actionFieldErrors } from "@/lib/action-result";

import { redirect } from "next/navigation";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";
import { requireSavePermission, requirePermission } from "@/core/permissions/require-module";
import {
  actionErrorMessage,
  businessPath,
  documentUrl,
  revalidateBusinessDocument,
} from "@/modules/documents/engine/document-action-helpers";
import { creditNoteInputSchema } from "./credit-note-input";
import { deleteCreditNote, duplicateCreditNote, saveCreditNote, voidCreditNote, type CreditNoteIntent, postDraftCreditNote } from "./credit-note-service";

import { formatZodFieldErrors } from "@/lib/zod-errors";

export type CreditNoteActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

const SECTION = "sales/credit-notes";

export async function saveCreditNoteAction(
  businessId: string,
  noteId: string | null,
  input: unknown,
  intent: CreditNoteIntent
): Promise<CreditNoteActionResult> {
  const { user } = await requireSavePermission(businessId, "sales", noteId, intent);
  const parsed = creditNoteInputSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Check the credit note fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
  }
  let id: string;
  try {
    id = saveCreditNote(businessId, user.id, parsed.data, intent, noteId ?? undefined);
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be saved."), fieldErrors: actionFieldErrors(error) };
  }
  revalidateBusinessDocument(businessId, SECTION, [noteId, id]);
  redirect(documentUrl(`${businessPath(businessId, SECTION)}/${id}`, { notice: intent === "post" ? "Credit note posted" : "Draft saved" }));
}

export async function duplicateCreditNoteAction(businessId: string, noteId: string) {
  const { user } = await requirePermission(businessId, "sales", "create");
  let id: string;
  try {
    id = duplicateCreditNote(businessId, user.id, noteId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be duplicated.") };
  }
  revalidateBusinessDocument(businessId, SECTION, [id]);
  copyDocumentTemplate(businessId, user.id, "sales-credit-note", noteId, id);
  copyHeaderCustomFields(businessId, user.id, "sales-credit-note", noteId, id);
  redirect(documentUrl(`${businessPath(businessId, SECTION)}/${id}`, { notice: "Credit note duplicated as draft" }));
}

export async function deleteCreditNoteAction(businessId: string, noteId: string) {
  const { user } = await requirePermission(businessId, "sales", "delete");
  try {
    deleteCreditNote(businessId, user.id, noteId);
    revalidateBusinessDocument(businessId, SECTION);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be deleted.") };
  }
}

export async function voidCreditNoteAction(businessId: string, noteId: string) {
  const { user } = await requirePermission(businessId, "sales", "delete");
  try {
    voidCreditNote(businessId, user.id, noteId);
    revalidateBusinessDocument(businessId, SECTION, [noteId]);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be voided.") };
  }
}

/** Posts a draft credit note from its page. */
export async function postDraftCreditNoteAction(businessId: string, noteId: string): Promise<{ error?: string }> {
  const { user } = await requirePermission(businessId, "sales", "post");
  try {
    postDraftCreditNote(businessId, user.id, noteId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be posted.") };
  }
  revalidateBusinessDocument(businessId, SECTION, [noteId]);
  return {};
}
