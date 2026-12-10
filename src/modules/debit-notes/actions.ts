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
import { debitNoteInputSchema } from "./debit-note-input";
import { deleteDebitNote, duplicateDebitNote, saveDebitNote, voidDebitNote, postDraftDebitNote } from "./debit-note-service";

import { formatZodFieldErrors } from "@/lib/zod-errors";

export type DebitNoteActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

const SECTION = "purchases/debit-notes";

export async function saveDebitNoteAction(
  businessId: string,
  noteId: string | null,
  input: unknown,
  intent: "draft" | "post"
): Promise<DebitNoteActionResult> {
  let id: string;
  try {
    const { user } = await requireSavePermission(businessId, "purchases", noteId, intent);
    const parsed = debitNoteInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the debit note fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    }
    id = saveDebitNote(businessId, user.id, parsed.data, intent, noteId ?? undefined);
  } catch (error) {
    return { error: actionErrorMessage(error, "The debit note could not be saved."), fieldErrors: actionFieldErrors(error) };
  }
  revalidateBusinessDocument(businessId, SECTION, [noteId, id]);
  redirect(documentUrl(`${businessPath(businessId, SECTION)}/${id}`, { notice: intent === "post" ? "Debit note posted" : "Draft saved" }));
}

export async function duplicateDebitNoteAction(businessId: string, noteId: string) {
  let userId: string;
  let id: string;
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    userId = user.id;
    id = duplicateDebitNote(businessId, user.id, noteId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The debit note could not be duplicated.") };
  }
  revalidateBusinessDocument(businessId, SECTION, [id]);
  copyDocumentTemplate(businessId, userId, "debit-note", noteId, id);
  copyHeaderCustomFields(businessId, userId, "debit-note", noteId, id);
  redirect(documentUrl(`${businessPath(businessId, SECTION)}/${id}`, { notice: "Debit note duplicated as draft" }));
}

export async function deleteDebitNoteAction(businessId: string, noteId: string) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "delete");
    deleteDebitNote(businessId, user.id, noteId);
    revalidateBusinessDocument(businessId, SECTION);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The debit note could not be deleted.") };
  }
}

export async function voidDebitNoteAction(businessId: string, noteId: string) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "delete");
    voidDebitNote(businessId, user.id, noteId);
    revalidateBusinessDocument(businessId, SECTION, [noteId]);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The debit note could not be voided.") };
  }
}

/** Posts a draft debit note from its page. */
export async function postDraftDebitNoteAction(businessId: string, noteId: string): Promise<{ error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "purchases", "post");
    postDraftDebitNote(businessId, user.id, noteId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The debit note could not be posted.") };
  }
  revalidateBusinessDocument(businessId, SECTION, [noteId]);
  return {};
}
