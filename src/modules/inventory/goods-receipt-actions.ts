"use server";

import { goodsReceiptInputSchema } from "./goods-receipt-input";
import { deleteGoodsReceipt, saveGoodsReceipt, postDraftGoodsReceipt, voidGoodsReceipt, type InventoryDocumentIntent } from "./goods-receipt-service";
import { goodsReceiptLinks, stoppedEdit } from "@/modules/documents/engine/job-documents";
import { stockDocumentMeanwhile } from "./stock-document-form-data";
import { saveStockDocumentAction, stockDocumentCommandAction } from "@/modules/documents/engine/document-action-helpers";

const target = (businessId: string) => ({
  label: "goods receipt",
  basePath: `/b/${businessId}/purchases/goods-receipts`,
  scope: "goods-receipts" as const,
  schema: goodsReceiptInputSchema,
});

export async function saveGoodsReceiptAction(
  businessId: string,
  receiptId: string | null,
  input: unknown,
  intent: InventoryDocumentIntent
) {
  return saveStockDocumentAction(target(businessId), businessId, receiptId, input, intent, (userId, data, id) => saveGoodsReceipt(businessId, userId, data, intent, id),
    (userId, data, error) => receiptId ? stoppedEdit(error) : stockDocumentMeanwhile("goods-receipt", businessId, userId, goodsReceiptLinks(data), error));
}

/** Posts a draft from its page or its list. */
export async function postGoodsReceiptAction(businessId: string, receiptId: string) {
  return stockDocumentCommandAction(target(businessId), businessId, receiptId, "post", (userId) => postDraftGoodsReceipt(businessId, userId, receiptId));
}

export async function voidGoodsReceiptAction(businessId: string, receiptId: string, day?: string) {
  return stockDocumentCommandAction(target(businessId), businessId, receiptId, "void", (userId) => voidGoodsReceipt(businessId, userId, receiptId, { day }));
}

export async function deleteGoodsReceiptAction(businessId: string, receiptId: string) {
  return stockDocumentCommandAction(target(businessId), businessId, receiptId, "delete", (userId) => deleteGoodsReceipt(businessId, userId, receiptId));
}
