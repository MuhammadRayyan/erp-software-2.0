import { shownNumber } from "@/lib/document-name";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import type { ReactNode } from "react";
import Link from "@/components/ui/link";
import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney } from "@/core/format";
import { DetailsSection, DetailsTable } from "./document-details";

export type RelatedDocumentRow = {
  id: string;
  number: string;
  date: string;
  status?: string;
  reference?: string | null;
  /** Amount of this document applied to the one being viewed, in `currency`. */
  allocatedMinor?: number | null;
  /** The document's own amount, in `currency`. */
  amountMinor?: number;
  /** Its page, where the rows are of more than one kind. */
  href?: string;
  /** What can be done with the row, in a last column. */
  action?: ReactNode;
};

type Column = "status" | "reference" | "allocated" | "amount";

/**
 * A Details-tab card listing documents made from or settled against this one
 * (credit and debit notes, receipts, payments, deliveries). Nothing when empty,
 * or only the title and `actions` when there are some.
 */
export function RelatedDocuments({
  title,
  numberLabel,
  basePath,
  rows,
  columns,
  currency,
  allocatedLabel = `${DOCUMENT_WORDS.usedFor} this`,
  actions,
}: {
  title: string;
  /** Header of the number column ("Receipt", "Credit note"). */
  numberLabel: string;
  /** Path the row's id is appended to, e.g. `/b/<id>/sales/receipts`. */
  basePath?: string;
  rows: RelatedDocumentRow[];
  columns: Column[];
  /** Required with the "allocated" and "amount" columns. */
  currency?: string;
  /** Header of the "allocated" column. */
  allocatedLabel?: string;
  /** Beside the title. */
  actions?: ReactNode;
}) {
  const has = (column: Column) => columns.includes(column);
  const hasActions = rows.some((row) => row.action);
  return (
    <DetailsSection title={title} actions={actions} hidden={!rows.length && !actions}>
      {rows.length > 0 && <DetailsTable className="data-table min-w-table-sm">
        <thead>
          <tr>
            <th>{numberLabel}</th>
            <th>Date</th>
            {has("status") && <th>Status</th>}
            {has("reference") && <th>Reference</th>}
            {has("amount") && <th className="text-right!">Amount</th>}
            {has("allocated") && <th className="text-right!">{allocatedLabel}</th>}
            {hasActions && <th><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td><Link href={row.href ?? `${basePath}/${row.id}`} className="tabular font-medium text-primary hover:underline">{shownNumber(row.number)}</Link></td>
              <td>{formatDate(row.date)}</td>
              {has("status") && <td>{row.status ? <StatusBadge status={row.status} /> : "—"}</td>}
              {has("reference") && <td className="text-muted-foreground">{row.reference || "—"}</td>}
              {has("amount") && <td className="money text-right">{row.amountMinor != null && currency ? formatMoney(row.amountMinor, currency) : "—"}</td>}
              {has("allocated") && <td className="money text-right">{row.allocatedMinor != null && currency ? formatMoney(row.allocatedMinor, currency) : "—"}</td>}
              {hasActions && <td className="text-right">{row.action}</td>}
            </tr>
          ))}
        </tbody>
      </DetailsTable>}
    </DetailsSection>
  );
}
