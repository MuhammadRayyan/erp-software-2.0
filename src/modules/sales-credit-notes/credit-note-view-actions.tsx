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
  voidDescription: "The credit note is kept and an opposite entry cancels it. A credit note with refunds can't be voided.",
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
}: {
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
      post={() => postDraftCreditNoteAction(businessId, noteId)}
      duplicate={() => duplicateCreditNoteAction(businessId, noteId)}
      voidNote={() => voidCreditNoteAction(businessId, noteId)}
      deleteDraft={() => deleteCreditNoteAction(businessId, noteId)}
    />
  );
}
