"use client";

import { NO_LONGER_COUNTS } from "@/lib/undo-words";
import { deleteDeliveryNoteAction, voidDeliveryNoteAction } from "./delivery-note-actions";
import type { InventoryDocumentStatus } from "./inventory-document";
import { invoiceActionOf, StockDocumentViewActions } from "./stock-document-actions-ui";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";

export function DeliveryNoteViewActions({ businessId, deliveryId, number, status, movedStock, canBeInvoiced, emailDefaults }: { businessId: string; deliveryId: string; number: string; status: InventoryDocumentStatus; movedStock: boolean; canBeInvoiced: boolean; emailDefaults?: DocumentEmailDefaults | null }) {
  return (
    <StockDocumentViewActions
      number={number}
      status={status}
      basePath={`/b/${businessId}/sales/delivery-notes`}
      documentId={deliveryId}
      pdfHref={`/api/businesses/${businessId}/documents/delivery-note/${deliveryId}/pdf`}
      email={emailDefaults ? { businessId, documentType: "delivery-note", defaults: emailDefaults } : undefined}
      invoiceAction={canBeInvoiced ? invoiceActionOf("delivery-note", businessId, deliveryId) : undefined}
      voidAction={() => voidDeliveryNoteAction(businessId, deliveryId)}
      deleteAction={() => deleteDeliveryNoteAction(businessId, deliveryId)}
      text={{
        deleted: "Draft delivery note deleted",
        voided: "Delivery note voided",
        voidDescription: movedStock ? `${NO_LONGER_COUNTS} Stock it moved comes back.` : NO_LONGER_COUNTS,
      }}
    />
  );
}
