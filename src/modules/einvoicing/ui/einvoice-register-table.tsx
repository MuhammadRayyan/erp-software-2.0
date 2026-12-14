"use client";

import { useMemo, type ReactNode } from "react";
import Link from "@/components/ui/link";
import { useColumns, type PlainColumn } from "@/components/columns-dropdown";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatDate, formatMoney } from "@/core/format";
import type { RegisterRow } from "@/modules/einvoicing/einvoice-service";
import { EInvoiceListCell, deadlinePhrase } from "@/modules/einvoicing/ui/status";

/** The e-invoice register list, with the shared Columns chooser in the filter row (`toolbar`). */
export function EInvoiceRegisterTable({
  businessId,
  rows,
  today,
  toolbar,
  serverSnapshot,
}: {
  businessId: string;
  rows: RegisterRow[];
  today: string;
  /** The status tabs and search, shown with the Columns button. */
  toolbar: ReactNode;
  serverSnapshot?: ColumnVisibility;
}) {
  const columns = useMemo<PlainColumn<RegisterRow>[]>(() => {
    const docHref = (row: RegisterRow) =>
      row.sourceType === "sales_invoice" ? `/b/${businessId}/sales/invoices/${row.sourceId}` : `/b/${businessId}/sales/credit-notes/${row.sourceId}`;
    return [
      {
        id: "document",
        header: "Document",
        enableHiding: false,
        cell: (row) => (
          <>
            <Link href={docHref(row)} className="tabular font-medium text-primary hover:underline">{row.number}</Link>
            <span className="block text-xs text-muted-foreground">{row.sourceType === "sales_invoice" ? "Invoice" : "Credit note"}</span>
          </>
        ),
      },
      { id: "date", header: "Date", cell: (row) => formatDate(row.documentDate) },
      { id: "customer", header: "Customer", cell: (row) => row.customerName },
      { id: "total", header: "Total", headerClassName: "text-right!", className: "money text-right", cell: (row) => formatMoney(row.totalMinor, row.currencyCode) },
      { id: "status", header: "E-invoice", cell: (row) => <EInvoiceListCell status={row.status} documentHref={docHref(row)} /> },
      {
        id: "reportBy",
        header: "Report by",
        cell: (row) =>
          row.reportDueDate && row.status !== "Accepted" && row.status !== "NotApplicable" ? (
            <span className={row.overdue ? "font-semibold text-danger" : ""}>
              {formatDate(row.reportDueDate)}
              <span className="block text-xs font-normal text-muted-foreground">{deadlinePhrase(row.reportDueDate, today)}</span>
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      { id: "details", header: "Details", className: "max-w-md text-sm text-muted-foreground", cell: (row) => row.issue ?? "—" },
    ];
  }, [businessId, today]);
  const { dropdown, orderColumns } = useColumns({ storageKey: "einvoice-register", businessId, serverSnapshot, columns });
  const shownColumns = orderColumns(columns);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3 border-b border-border">
        {toolbar}
        {rows.length ? <div className="pb-2">{dropdown}</div> : null}
      </div>
      {rows.length ? (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface-raised">
          <table className="data-table min-w-table-xl">
            <thead>
              <tr>
                {shownColumns.map((column) => (
                  <th key={column.id} className={column.headerClassName}>{column.header}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  {shownColumns.map((column) => (
                    <td key={column.id} className={column.className}>{column.cell(row)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length >= 500 && <p className="px-3 py-2 text-xs text-muted-foreground">Showing the first 500. Narrow the filter or search.</p>}
        </div>
      ) : null}
    </>
  );
}
