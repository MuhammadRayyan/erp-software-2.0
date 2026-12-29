"use client";

import type { NoteVoidLock } from "@/modules/documents/engine/note-edit-lock";
import { NoteDocumentViewActions } from "@/components/documents/note-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import type { CreditNoteStatus } from "./credit-note-service";

export function CreditNoteViewActions({
  businessId,
  noteId,
  creditNoteNumber,
  documentStatus,
  journalEntryId,
  emailDefaults,
  eInvoiceLock = null,
  needsApproval,
  voidLock,
}: {
  voidLock: NoteVoidLock;
  businessId: string;
  noteId: string;
  creditNoteNumber: string;
  documentStatus: CreditNoteStatus;
  journalEntryId: string | null;
  emailDefaults: DocumentEmailDefaults;
  /** Set when the e-invoice is queued (module on), sent or accepted: editing and voiding are blocked. */
  eInvoiceLock?: string | null;
  needsApproval: boolean;
}) {
  return (
    <NoteDocumentViewActions
      kind="sales-credit-note"
      businessId={businessId}
      noteId={noteId}
      noteNumber={creditNoteNumber}
      documentStatus={documentStatus}
      journalEntryId={journalEntryId}
      emailDefaults={emailDefaults}
      locked={Boolean(eInvoiceLock)}
      needsApproval={needsApproval}
      voidLock={voidLock}
    />
  );
}
