"use client";

import { SettlementDocumentViewActions } from "@/components/documents/settlement-document-actions";
import { RECEIPT_CONFIG } from "@/components/documents/settlement-document-config";
import { deleteDraftReceiptAction, submitOrPostDraftReceiptAction, voidReceiptAction } from "./actions";

export function ReceiptViewActions({
  businessId,
  receiptId,
  receiptNumber,
  status,
  journalEntryId,
  reopensInvoices = [],
}: {
  businessId: string;
  receiptId: string;
  receiptNumber: string;
  status: "draft" | "pending_approval" | "posted" | "void";
  journalEntryId?: string | null;
  /** Invoices this payment settles; voiding it opens them again. */
  reopensInvoices?: string[];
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
      submitOrPost={(intent) => submitOrPostDraftReceiptAction(businessId, receiptId, intent)}
      deleteDraft={() => deleteDraftReceiptAction(businessId, receiptId)}
      reverse={() => voidReceiptAction(businessId, receiptId)}
    />
  );
}
