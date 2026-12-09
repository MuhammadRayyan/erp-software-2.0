"use client";

import { SettlementDocumentViewActions } from "@/components/documents/settlement-document-actions";
import { SUPPLIER_PAYMENT_CONFIG } from "@/components/documents/settlement-document-config";
import { deleteDraftSupplierPaymentAction, submitOrPostDraftSupplierPaymentAction, voidSupplierPaymentAction } from "./actions";

export function SupplierPaymentViewActions({
  businessId,
  paymentId,
  paymentNumber,
  status,
  journalEntryId,
  reopensInvoices = [],
}: {
  businessId: string;
  paymentId: string;
  paymentNumber: string;
  status: "draft" | "pending_approval" | "posted" | "void";
  journalEntryId?: string | null;
  /** Purchase invoices this payment settles; voiding it opens them again. */
  reopensInvoices?: string[];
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
      submitOrPost={(intent) => submitOrPostDraftSupplierPaymentAction(businessId, paymentId, intent)}
      deleteDraft={() => deleteDraftSupplierPaymentAction(businessId, paymentId)}
      reverse={() => voidSupplierPaymentAction(businessId, paymentId)}
    />
  );
}
