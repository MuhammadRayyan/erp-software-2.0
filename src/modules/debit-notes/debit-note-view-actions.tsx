"use client";

import type { NoteVoidLock } from "@/modules/documents/engine/note-edit-lock";
import { NoteDocumentViewActions } from "@/components/documents/note-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import type { DebitNoteStatus } from "./debit-note-service";

export function DebitNoteViewActions({
  businessId,
  noteId,
  debitNoteNumber,
  documentStatus,
  journalEntryId,
  emailDefaults,
  voidLock,
}: {
  voidLock: NoteVoidLock;
  businessId: string;
  noteId: string;
  debitNoteNumber: string;
  documentStatus: DebitNoteStatus;
  journalEntryId: string | null;
  emailDefaults?: DocumentEmailDefaults;
}) {
  return (
    <NoteDocumentViewActions
      kind="debit-note"
      businessId={businessId}
      noteId={noteId}
      noteNumber={debitNoteNumber}
      documentStatus={documentStatus}
      journalEntryId={journalEntryId}
      emailDefaults={emailDefaults}
      voidLock={voidLock}
    />
  );
}
