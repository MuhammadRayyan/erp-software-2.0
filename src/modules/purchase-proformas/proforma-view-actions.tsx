"use client";

import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { PurchaseProformaStatus } from "./proforma-service";

export function PurchaseProformaViewActions({
  businessId, proformaId, proformaNumber, documentStatus, reopen, leftToInvoice,
}: {
  businessId: string;
  proformaId: string;
  proformaNumber: string;
  documentStatus: PurchaseProformaStatus;
  /** Cancelled: what Reopen makes it. */
  reopen: "issued" | "draft" | null;
  /** Not copied to an invoice yet, and something is left of it: a further copy is the exception. */
  leftToInvoice: boolean;
}) {
  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={proformaId}
      documentNumber={proformaNumber}
      kind="purchase-proforma"
      status={documentStatus}
      without={[!reopen && "reopen"]}
      reopenPermission={reopen === "issued" ? "approve" : "edit"}
      convertNext={leftToInvoice}
    />
  );
}
