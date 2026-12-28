"use client";

import { deleteGoodsReceiptAction, voidGoodsReceiptAction } from "./goods-receipt-actions";
import type { InventoryDocumentStatus } from "./inventory-document";
import { invoiceActionOf, StockDocumentViewActions } from "./stock-document-actions-ui";

export function GoodsReceiptViewActions({ businessId, receiptId, number, status, canBeInvoiced }: { businessId: string; receiptId: string; number: string; status: InventoryDocumentStatus; canBeInvoiced: boolean }) {
  return (
    <StockDocumentViewActions
      number={number}
      status={status}
      basePath={`/b/${businessId}/purchases/goods-receipts`}
      documentId={receiptId}
      pdfHref={`/api/businesses/${businessId}/documents/goods-receipt/${receiptId}/pdf`}
      invoiceAction={canBeInvoiced ? invoiceActionOf("goods-receipt", businessId, receiptId) : undefined}
      voidAction={() => voidGoodsReceiptAction(businessId, receiptId)}
      deleteAction={() => deleteGoodsReceiptAction(businessId, receiptId)}
      text={{
        deleted: "Draft goods receipt deleted",
        voided: "Goods receipt voided",
        voidDescription: "The receipt stays in history and stock is reversed. This is blocked if the stock has already been consumed.",
      }}
    />
  );
}
