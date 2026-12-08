"use client";

import { useMemo } from "react";
import { NoteDocumentTable, type NoteDocumentTableConfig } from "@/components/documents/note-document-table";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import type { DebitNoteStatus } from "./debit-note-service";

type Row = {
  id: string;
  debit_note_number: string;
  supplier_id: string;
  supplier_name: string;
  debit_note_date: string;
  reference: string | null;
  document_status: DebitNoteStatus;
  total_minor: number;
  currency_code: string;
  currency_minor_unit: number;
  projectIds: string[];
  projectNames: string[];
};

const CONFIG: NoteDocumentTableConfig = {
  kind: "debit-note",
  basePath: "/purchases/debit-notes",
  storageKey: "debit-notes",
  documentType: "Debit Note",
  numberHeader: "Debit Note",
  listName: "debit notes",
  noun: "Debit note",
  party: { param: "supplierId", label: "Supplier", plural: "suppliers" },
  columnIds: { number: "debit_note_number", party: "supplier_name", date: "debit_note_date", total: "total", status: "status" },
  projectColumn: false,
  referenceColumnId: "reference",
  minWidth: "min-w-table-lg",
  totalLabel: "Total Debited",
};

export function DebitNoteTable({
  businessId,
  debitNotes,
  serverSnapshot,
  initialFrom = "",
  initialTo = "",
}: {
  businessId: string;
  debitNotes: Row[];
  serverSnapshot?: ColumnVisibility;
  initialFrom?: string;
  initialTo?: string;
}) {
  const rows = useMemo(
    () =>
      debitNotes.map((note) => ({
        id: note.id,
        number: note.debit_note_number,
        partyId: note.supplier_id,
        partyName: note.supplier_name,
        date: note.debit_note_date,
        searchText: `${note.debit_note_number} ${note.supplier_name}`,
        reference: note.reference,
        totalMinor: note.total_minor,
        currencyCode: note.currency_code,
        currencyMinorUnit: note.currency_minor_unit,
        status: note.document_status,
        projectIds: note.projectIds,
        projectNames: note.projectNames,
      })),
    [debitNotes],
  );
  return (
    <NoteDocumentTable
      businessId={businessId}
      rows={rows}
      config={CONFIG}
      serverSnapshot={serverSnapshot}
      initialFrom={initialFrom}
      initialTo={initialTo}
    />
  );
}
