"use client";

import { deletePostedDocumentAction } from "@/modules/history/actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { SettlementDocumentViewActions } from "@/components/documents/settlement-document-actions";
import { RECEIPT_CONFIG } from "@/components/documents/settlement-document-config";
import { deleteDraftReceiptAction, submitOrPostDraftReceiptAction } from "./actions";

export function ReceiptViewActions({
  businessId,
  receiptId,
  receiptNumber,
  status,
  journalEntryId,
  reopensInvoices = [],
  voidNote,
  emailDefaults,
}: {
  businessId: string;
  receiptId: string;
  receiptNumber: string;
  status: "draft" | "pending_approval" | "posted" | "void";
  journalEntryId?: string | null;
  /** Invoices this payment settles; voiding it opens them again. */
  reopensInvoices?: string[];
  voidNote?: string;
  emailDefaults?: DocumentEmailDefaults;
}) {
  return (
    <SettlementDocumentViewActions
      config={RECEIPT_CONFIG}
      businessId={businessId}
      documentId={receiptId}
      documentNumber={receiptNumber}
      status={status}
      journalEntryId={journalEntryId}
      reopensDocuments={reopensInvoices}
      voidNote={voidNote}
      emailDefaults={emailDefaults}
      submitOrPost={(intent) => submitOrPostDraftReceiptAction(businessId, receiptId, intent)}
      deleteDraft={() => deleteDraftReceiptAction(businessId, receiptId)}
      deletePosted={() => deletePostedDocumentAction(businessId, "receipt", receiptId)}
    />
  );
}
