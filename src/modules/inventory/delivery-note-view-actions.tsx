"use client";

import { deleteDeliveryNoteAction, voidDeliveryNoteAction } from "./delivery-note-actions";
import type { InventoryDocumentStatus } from "./inventory-document";
import { StockDocumentViewActions } from "./stock-document-actions-ui";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";

export function DeliveryNoteViewActions({ businessId, deliveryId, number, status, emailDefaults }: { businessId: string; deliveryId: string; number: string; status: InventoryDocumentStatus; emailDefaults?: DocumentEmailDefaults | null }) {
  return (
    <StockDocumentViewActions
      number={number}
      status={status}
      basePath={`/b/${businessId}/sales/delivery-notes`}
      documentId={deliveryId}
      pdfHref={`/api/businesses/${businessId}/documents/delivery-note/${deliveryId}/pdf`}
      email={emailDefaults ? { businessId, documentType: "delivery-note", defaults: emailDefaults } : undefined}
      voidAction={() => voidDeliveryNoteAction(businessId, deliveryId)}
      deleteAction={() => deleteDeliveryNoteAction(businessId, deliveryId)}
      text={{
        deleted: "Draft delivery note deleted",
        voided: "Delivery note voided",
        voidDescription: "Any stock it moved returns and its journal is reversed.",
      }}
    />
  );
}
