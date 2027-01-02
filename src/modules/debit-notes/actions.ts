"use server";

import { getDebitableBills } from "./debitable-bills";
import { errorLinks, type DocumentLink } from "@/lib/document-links";
import { openSaved } from "@/lib/open-saved";
import { documentNotice } from "@/lib/saved-notice";
import { actionFieldErrors } from "@/lib/action-result";

import { requireSavePermission, requirePermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
import {
  actionErrorMessage,
  businessPath,
  recordStatus,
  revalidateBusinessDocument,
} from "@/modules/documents/engine/document-action-helpers";
import { debitNoteInputSchema } from "./debit-note-input";
import { deleteDebitNote, saveDebitNote, voidDebitNote, postDraftDebitNote, keepDebitedGoods } from "./debit-note-service";

import { formatZodFieldErrors } from "@/lib/zod-errors";

export type DebitNoteActionResult = { error?: string; links?: DocumentLink[]; fieldErrors?: Record<string, string[]> };

const SECTION = "purchases/debit-notes";

export async function saveDebitNoteAction(
  businessId: string,
  noteId: string | null,
  input: unknown,
  intent: "draft" | "post"
): Promise<DebitNoteActionResult> {
  let id: string;
  let before: string | undefined;
  try {
    const { user } = await requireSavePermission(businessId, "purchases", noteId, intent);
    const parsed = debitNoteInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the debit note fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    }
    before = recordStatus(businessId, user.id, "debit_notes", noteId);
    id = saveDebitNote(businessId, user.id, parsed.data, intent, noteId ?? undefined);
  } catch (error) {
    return { error: actionErrorMessage(error, "The debit note could not be saved."), fieldErrors: actionFieldErrors(error), links: errorLinks(error) };
  }
  revalidateBusinessDocument(businessId, SECTION, [noteId, id]);
  return openSaved(businessId, { path: `${businessPath(businessId, SECTION)}/${id}`, notice: documentNotice("Debit note", before, intent === "post" ? "posted" : "draft"), created: !noteId });
}

export async function deleteDebitNoteAction(businessId: string, noteId: string) {
  try {
    const { user } = await requireDeleteDraftPermission(businessId, "purchases", noteId);
    deleteDebitNote(businessId, user.id, noteId);
    revalidateBusinessDocument(businessId, SECTION);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The debit note could not be deleted.") };
  }
}

export async function voidDebitNoteAction(businessId: string, noteId: string, day?: string) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "delete");
    voidDebitNote(businessId, user.id, noteId, { day });
    revalidateBusinessDocument(businessId, SECTION, [noteId]);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The debit note could not be cancelled.") };
  }
}

/** "They stay" beside the goods a posted note debits. */
export async function keepDebitedGoodsAction(businessId: string, noteId: string, itemId: string): Promise<{ error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "purchases", "post");
    keepDebitedGoods(businessId, user.id, noteId, itemId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The debit note could not be changed.") };
  }
  revalidateBusinessDocument(businessId, SECTION, [noteId]);
  return {};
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

/** Invoices of a supplier that can be debited, for the form when another one is chosen. */
export async function debitableBillsAction(businessId: string, partyId: string, noteId?: string): Promise<{ invoices?: ReturnType<typeof getDebitableBills>; error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "purchases", "view");
    return { invoices: getDebitableBills(businessId, user.id, String(partyId), { id: noteId }) };
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase invoices could not be read.") };
  }
}
