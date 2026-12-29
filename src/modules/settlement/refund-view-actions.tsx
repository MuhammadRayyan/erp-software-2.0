"use client";

import { deletePostedDocumentAction } from "@/modules/history/actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { SettlementDocumentViewActions } from "@/components/documents/settlement-document-actions";
import { REFUND_CONFIG } from "@/components/documents/settlement-document-config";
import { deleteDraftRefundAction, submitOrPostDraftRefundAction } from "./refund-actions";

export function RefundViewActions({
  businessId,
  side,
  refundId,
  refundNumber,
  status,
  journalEntryId,
  listHref,
  paysBack,
  voidNote,
  emailDefaults,
}: {
  businessId: string;
  side: "customer" | "supplier";
  refundId: string;
  refundNumber: string;
  status: "draft" | "pending_approval" | "posted" | "void";
  journalEntryId?: string | null;
  listHref: string;
  /** Numbers of the receipts, payments and notes it pays back; voiding it gives their credit back. */
  paysBack: string[];
  voidNote?: string;
  emailDefaults?: DocumentEmailDefaults;
}) {
  return (
    <SettlementDocumentViewActions
      config={REFUND_CONFIG[side]}
      businessId={businessId}
      documentId={refundId}
      documentNumber={refundNumber}
      status={status}
      journalEntryId={journalEntryId}
      listHref={listHref}
      reopensDocuments={paysBack}
      voidNote={voidNote}
      emailDefaults={emailDefaults}
      submitOrPost={(intent) => submitOrPostDraftRefundAction(businessId, side, refundId, intent)}
      deleteDraft={() => deleteDraftRefundAction(businessId, side, refundId)}
      deletePosted={() => deletePostedDocumentAction(businessId, side === "customer" ? "customer_refund" : "supplier_refund", refundId)}
    />
  );
}
