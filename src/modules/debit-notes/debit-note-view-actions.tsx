"use client";

import { NoteDocumentViewActions, type NoteDocumentViewConfig } from "@/components/documents/note-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { deleteDebitNoteAction, duplicateDebitNoteAction, voidDebitNoteAction, postDraftDebitNoteAction } from "./actions";
import type { DebitNoteStatus } from "./debit-note-service";

const CONFIG: NoteDocumentViewConfig = {
  kind: "debit-note",
  basePath: "/purchases/debit-notes",
  documentType: "Debit note",
  noun: "Debit note",
  voidDescription: "The debit note is kept and an opposite entry cancels it.",
};

export function DebitNoteViewActions({
  businessId,
  noteId,
  debitNoteNumber,
  documentStatus,
  journalEntryId,
  emailDefaults,
  needsApproval,
}: {
  businessId: string;
  noteId: string;
  debitNoteNumber: string;
  documentStatus: DebitNoteStatus;
  journalEntryId: string | null;
  emailDefaults?: DocumentEmailDefaults;
  needsApproval: boolean;
}) {
  return (
    <NoteDocumentViewActions
      config={CONFIG}
      businessId={businessId}
      noteId={noteId}
      noteNumber={debitNoteNumber}
      documentStatus={documentStatus}
      journalEntryId={journalEntryId}
      emailDefaults={emailDefaults}
      needsApproval={needsApproval}
      post={() => postDraftDebitNoteAction(businessId, noteId)}
      duplicate={() => duplicateDebitNoteAction(businessId, noteId)}
      voidNote={() => voidDebitNoteAction(businessId, noteId)}
      deleteDraft={() => deleteDebitNoteAction(businessId, noteId)}
    />
  );
}
