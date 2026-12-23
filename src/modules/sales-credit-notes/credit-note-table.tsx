"use client";

import { NoteDocumentTable, type NoteDocumentTableConfig, type NoteDocumentTableProps } from "@/components/documents/note-document-table";

const CONFIG: NoteDocumentTableConfig = {
  kind: "sales-credit-note",
  basePath: "/sales/credit-notes",
  storageKey: "sales-credit-notes",
  documentType: "Credit note",
  numberHeader: "Credit note",
  listName: "credit notes",
  noun: "Credit note",
  party: { param: "customerId", label: "Customer", plural: "customers" },
  columnIds: { number: "credit_note_number", party: "customer_name", date: "date", total: "total_minor", status: "document_status" },
  projectColumn: true,
  invoice: { columnId: "source_invoice_id", label: "Invoice", basePath: "/sales/invoices", menuLabel: "View invoice" },
  minWidth: "min-w-table-xl",
  totalLabel: "Total credited",
};

export function CreditNoteTable(props: NoteDocumentTableProps) {
  return <NoteDocumentTable config={CONFIG} {...props} />;
}
