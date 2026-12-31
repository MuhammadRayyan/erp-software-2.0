"use server";

import { deliveryNoteInputSchema } from "./delivery-note-input";
import { deleteDeliveryNote, saveDeliveryNote, postDraftDeliveryNote, voidDeliveryNote, type InventoryDocumentIntent } from "./delivery-note-service";
import { deliveryNoteLinks, stoppedEdit } from "@/modules/documents/engine/job-documents";
import { stockDocumentMeanwhile } from "./stock-document-form-data";
import { saveStockDocumentAction, stockDocumentCommandAction } from "@/modules/documents/engine/document-action-helpers";

const target = (businessId: string) => ({
  label: "delivery note",
  basePath: `/b/${businessId}/sales/delivery-notes`,
  scope: "delivery-notes" as const,
  schema: deliveryNoteInputSchema,
});

export async function saveDeliveryNoteAction(
  businessId: string,
  deliveryId: string | null,
  input: unknown,
  intent: InventoryDocumentIntent
) {
  return saveStockDocumentAction(target(businessId), businessId, deliveryId, input, intent, (userId, data, id) => saveDeliveryNote(businessId, userId, data, intent, id),
    (userId, data, error) => deliveryId ? stoppedEdit(error) : stockDocumentMeanwhile("delivery-note", businessId, userId, deliveryNoteLinks(data), error));
}

/** Posts a draft from its page or its list. */
export async function postDeliveryNoteAction(businessId: string, deliveryId: string) {
  return stockDocumentCommandAction(target(businessId), businessId, deliveryId, "post", (userId) => postDraftDeliveryNote(businessId, userId, deliveryId));
}

export async function voidDeliveryNoteAction(businessId: string, deliveryId: string, day?: string) {
  return stockDocumentCommandAction(target(businessId), businessId, deliveryId, "void", (userId) => voidDeliveryNote(businessId, userId, deliveryId, { day }));
}

export async function deleteDeliveryNoteAction(businessId: string, deliveryId: string) {
  return stockDocumentCommandAction(target(businessId), businessId, deliveryId, "delete", (userId) => deleteDeliveryNote(businessId, userId, deliveryId));
}
