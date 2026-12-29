"use client";

import type { NoteVoidLock } from "@/modules/documents/engine/note-edit-lock";
import { NoteDocumentViewActions, type NoteDocumentViewConfig } from "@/components/documents/note-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { deleteCreditNoteAction, duplicateCreditNoteAction, voidCreditNoteAction, postDraftCreditNoteAction } from "./actions";
import type { CreditNoteStatus } from "./credit-note-service";

const CONFIG: NoteDocumentViewConfig = {
  kind: "sales-credit-note",
  basePath: "/sales/credit-notes",
  documentType: "Credit note",
  noun: "Credit note",
};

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
      config={CONFIG}
      businessId={businessId}
      noteId={noteId}
      noteNumber={creditNoteNumber}
      documentStatus={documentStatus}
      journalEntryId={journalEntryId}
      emailDefaults={emailDefaults}
      locked={Boolean(eInvoiceLock)}
      needsApproval={needsApproval}
      voidLock={voidLock}
      post={() => postDraftCreditNoteAction(businessId, noteId)}
      duplicate={() => duplicateCreditNoteAction(businessId, noteId)}
      voidNote={() => voidCreditNoteAction(businessId, noteId)}
      deleteDraft={() => deleteCreditNoteAction(businessId, noteId)}
    />
  );
}
