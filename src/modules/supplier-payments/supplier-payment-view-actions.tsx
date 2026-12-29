"use client";

import { deletePostedDocumentAction } from "@/modules/history/actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { SettlementDocumentViewActions } from "@/components/documents/settlement-document-actions";
import { SUPPLIER_PAYMENT_CONFIG } from "@/components/documents/settlement-document-config";
import { deleteDraftSupplierPaymentAction, submitOrPostDraftSupplierPaymentAction } from "./actions";

export function SupplierPaymentViewActions({
  businessId,
  paymentId,
  paymentNumber,
  status,
  journalEntryId,
  reopensInvoices = [],
  voidNote,
  emailDefaults,
}: {
  businessId: string;
  paymentId: string;
  paymentNumber: string;
  status: "draft" | "pending_approval" | "posted" | "void";
  journalEntryId?: string | null;
  /** Purchase invoices this payment settles; voiding it opens them again. */
  reopensInvoices?: string[];
  voidNote?: string;
  emailDefaults?: DocumentEmailDefaults;
}) {
  return (
    <SettlementDocumentViewActions
      config={SUPPLIER_PAYMENT_CONFIG}
      businessId={businessId}
      documentId={paymentId}
      documentNumber={paymentNumber}
      status={status}
      journalEntryId={journalEntryId}
      reopensDocuments={reopensInvoices}
      voidNote={voidNote}
      emailDefaults={emailDefaults}
      submitOrPost={(intent) => submitOrPostDraftSupplierPaymentAction(businessId, paymentId, intent)}
      deleteDraft={() => deleteDraftSupplierPaymentAction(businessId, paymentId)}
      deletePosted={() => deletePostedDocumentAction(businessId, "supplier_payment", paymentId)}
    />
  );
}
