"use client";

import { StockDocumentTable, type StockDocumentTableConfig, type StockDocumentTableProps } from "./stock-document-table";

const CONFIG: StockDocumentTableConfig = {
  kind: "delivery-note",
  path: "sales/delivery-notes",
  storageKey: "delivery-notes",
  columnIds: { number: "delivery_number", party: "customer_name" },
  numberHeader: "Delivery",
  csvNumberHeader: "Delivery Number",
  partyLabel: "Customer",
  partyParam: "customerId",
  plural: "delivery notes",
  dateLabel: "Delivery",
  referenceLabel: "Customer PO no.",
};

export function DeliveryNoteTable(props: StockDocumentTableProps) {
  return <StockDocumentTable config={CONFIG} {...props} />;
}
