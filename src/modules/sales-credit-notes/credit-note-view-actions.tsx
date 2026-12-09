"use client";

import { NoteDocumentViewActions, type NoteDocumentViewConfig } from "@/components/documents/note-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { deleteCreditNoteAction, duplicateCreditNoteAction, voidCreditNoteAction, postDraftCreditNoteAction } from "./actions";
import type { CreditNoteStatus } from "./credit-note-service";

const CONFIG: NoteDocumentViewConfig = {
  kind: "sales-credit-note",
  basePath: "/sales/credit-notes",
  documentType: "Credit note",
  noun: "Credit note",
  voidDescription: "This retains the credit note and creates a balanced reversing journal entry. A credit note with refund allocations cannot be voided.",
};

export function CreditNoteViewActions({
  businessId,
  noteId,
  creditNoteNumber,
  documentStatus,
  journalEntryId,
  emailDefaults,
  eInvoiceLock = null,
}: {
  businessId: string;
  noteId: string;
  creditNoteNumber: string;
  documentStatus: CreditNoteStatus;
  journalEntryId: string | null;
  emailDefaults: DocumentEmailDefaults;
  /** Set when the e-invoice is queued, sent or accepted: editing and voiding are blocked. */
  eInvoiceLock?: string | null;
}) {
  return (
    <NoteDocumentViewActions
      config={CONFIG}
      businessId={businessId}
      noteId={noteId}
      noteNumber={creditNoteNumber}
      documentStatus={documentStatus}
      journalEntryId={journalEntryId}
      emailDefaults={emailDefaults}
      locked={Boolean(eInvoiceLock)}
      post={() => postDraftCreditNoteAction(businessId, noteId)}
      duplicate={() => duplicateCreditNoteAction(businessId, noteId)}
      voidNote={() => voidCreditNoteAction(businessId, noteId)}
      deleteDraft={() => deleteCreditNoteAction(businessId, noteId)}
    />
  );
}
