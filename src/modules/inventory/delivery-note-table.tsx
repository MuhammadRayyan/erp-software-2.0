"use client";

import type { ColumnVisibility } from "@/components/use-column-visibility";
import { StockDocumentTable, type StockDocumentTableConfig } from "./stock-document-table";

export type DeliveryNoteRow = {
  id: string;
  delivery_number: string;
  customer_name: string;
  date: string;
  location_code: string | null;
  quantity_micros: number;
  linked_to: string;
  document_status: string;
};

const deliveryNoteTable: StockDocumentTableConfig<DeliveryNoteRow> = {
  path: "sales/delivery-notes",
  storageKey: "delivery-notes",
  pdfType: "delivery-note",
  number: (row) => row.delivery_number,
  numberKey: "delivery_number",
  numberHeader: "Delivery",
  csvNumberHeader: "Delivery Number",
  partyName: (row) => row.customer_name,
  partyKey: "customer_name",
  partyLabel: "Customer",
  partyParam: "customerId",
  plural: "delivery notes",
  dateLabel: "Delivery",
  editLabel: "Edit note",
};

export function DeliveryNoteTable(props: {
  businessId: string;
  rows: DeliveryNoteRow[];
  usesLocations: boolean;
  serverSnapshot?: ColumnVisibility;
}) {
  return <StockDocumentTable config={deliveryNoteTable} {...props} />;
}
