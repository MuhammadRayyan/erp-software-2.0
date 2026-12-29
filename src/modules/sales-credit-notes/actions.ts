"use server";

import { errorLinks, type DocumentLink } from "@/lib/document-links";
import { openSaved } from "@/lib/open-saved";
import { COPIED_NOTICE, documentNotice } from "@/lib/saved-notice";
import { actionFieldErrors } from "@/lib/action-result";

import { redirect } from "next/navigation";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";
import { requireSavePermission, requirePermission } from "@/core/permissions/require-module";
import {
  actionErrorMessage,
  businessPath,
  documentUrl,
  recordStatus,
  revalidateBusinessDocument,
} from "@/modules/documents/engine/document-action-helpers";
import { creditNoteInputSchema } from "./credit-note-input";
import { deleteCreditNote, duplicateCreditNote, saveCreditNote, voidCreditNote, type CreditNoteIntent, postDraftCreditNote } from "./credit-note-service";

import { formatZodFieldErrors } from "@/lib/zod-errors";

export type CreditNoteActionResult = { error?: string; links?: DocumentLink[]; fieldErrors?: Record<string, string[]> };

const SECTION = "sales/credit-notes";

export async function saveCreditNoteAction(
  businessId: string,
  noteId: string | null,
  input: unknown,
  intent: CreditNoteIntent
): Promise<CreditNoteActionResult> {
  let id: string;
  let before: string | undefined;
  try {
    const { user } = await requireSavePermission(businessId, "sales", noteId, intent);
    const parsed = creditNoteInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the credit note fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    }
    before = recordStatus(businessId, user.id, "sales_credit_notes", noteId);
    id = saveCreditNote(businessId, user.id, parsed.data, intent, noteId ?? undefined);
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be saved."), fieldErrors: actionFieldErrors(error), links: errorLinks(error) };
  }
  revalidateBusinessDocument(businessId, SECTION, [noteId, id]);
  return openSaved(businessId, { path: `${businessPath(businessId, SECTION)}/${id}`, notice: documentNotice("Credit note", before, intent === "post" ? "posted" : "draft"), created: !noteId });
}

export async function duplicateCreditNoteAction(businessId: string, noteId: string) {
  let userId: string;
  let id: string;
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    userId = user.id;
    id = duplicateCreditNote(businessId, user.id, noteId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be duplicated.") };
  }
  revalidateBusinessDocument(businessId, SECTION, [id]);
  copyDocumentTemplate(businessId, userId, "sales-credit-note", noteId, id);
  copyHeaderCustomFields(businessId, userId, "sales-credit-note", noteId, id);
  redirect(documentUrl(`${businessPath(businessId, SECTION)}/${id}/edit`, { notice: COPIED_NOTICE }));
}

export async function deleteCreditNoteAction(businessId: string, noteId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "delete");
    deleteCreditNote(businessId, user.id, noteId);
    revalidateBusinessDocument(businessId, SECTION);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be deleted.") };
  }
}

export async function voidCreditNoteAction(businessId: string, noteId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "delete");
    voidCreditNote(businessId, user.id, noteId);
    revalidateBusinessDocument(businessId, SECTION, [noteId]);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be voided.") };
  }
}

/** Posts a draft credit note from its page. */
export async function postDraftCreditNoteAction(businessId: string, noteId: string): Promise<{ error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "sales", "post");
    postDraftCreditNote(businessId, user.id, noteId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be posted.") };
  }
  revalidateBusinessDocument(businessId, SECTION, [noteId]);
  return {};
}
