"use client";

import { SUPPLIER_NOTE_NUMBER } from "./debit-note-input";
import { NoteDocumentTable, type NoteDocumentTableConfig, type NoteDocumentTableProps } from "@/components/documents/note-document-table";

const CONFIG: NoteDocumentTableConfig = {
  kind: "debit-note",
  basePath: "/purchases/debit-notes",
  storageKey: "debit-notes",
  documentType: "Debit note",
  numberHeader: "Debit note",
  listName: "debit notes",
  noun: "Debit note",
  party: { param: "supplierId", label: "Supplier", plural: "suppliers" },
  columnIds: { number: "debit_note_number", party: "supplier_name", date: "debit_note_date", total: "total", status: "status" },
  projectColumn: false,
  reference: { columnId: "reference", label: SUPPLIER_NOTE_NUMBER },
  minWidth: "min-w-table-lg",
  totalLabel: "Total debited",
};

export function DebitNoteTable(props: NoteDocumentTableProps) {
  return <NoteDocumentTable config={CONFIG} {...props} />;
}
