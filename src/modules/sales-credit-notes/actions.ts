"use server";

import { getCreditableInvoices } from "./creditable-invoices";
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
import { creditNoteInputSchema } from "./credit-note-input";
import { deleteCreditNote, saveCreditNote, voidCreditNote, type CreditNoteIntent, postDraftCreditNote } from "./credit-note-service";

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

export async function deleteCreditNoteAction(businessId: string, noteId: string) {
  try {
    const { user } = await requireDeleteDraftPermission(businessId, "sales", noteId);
    deleteCreditNote(businessId, user.id, noteId);
    revalidateBusinessDocument(businessId, SECTION);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be deleted.") };
  }
}

export async function voidCreditNoteAction(businessId: string, noteId: string, day?: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "delete");
    voidCreditNote(businessId, user.id, noteId, { day });
    revalidateBusinessDocument(businessId, SECTION, [noteId]);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The credit note could not be cancelled.") };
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

/** Invoices of a customer that can be credited, for the form when another one is chosen. */
export async function creditableInvoicesAction(businessId: string, partyId: string, noteId?: string): Promise<{ invoices?: ReturnType<typeof getCreditableInvoices>; error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "sales", "view");
    return { invoices: getCreditableInvoices(businessId, user.id, String(partyId), { id: noteId }) };
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoices could not be read.") };
  }
}
