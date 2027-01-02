"use client";

import { StockDocumentTable, type StockDocumentTableConfig, type StockDocumentTableProps } from "./stock-document-table";

const CONFIG: StockDocumentTableConfig = {
  kind: "goods-receipt",
  path: "purchases/goods-receipts",
  storageKey: "goods-receipts",
  columnIds: { number: "receipt_number", party: "supplier_name" },
  numberHeader: "Receipt",
  csvNumberHeader: "Receipt Number",
  partyLabel: "Supplier",
  partyParam: "supplierId",
  plural: "goods receipts",
  dateLabel: "Receipt",
  referenceLabel: "Our no.",
  referenceHidden: true,
};

export function GoodsReceiptTable(props: StockDocumentTableProps) {
  return <StockDocumentTable config={CONFIG} {...props} />;
}
