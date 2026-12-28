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
};

type Column = "status" | "reference" | "allocated" | "amount";

/**
 * A Details-tab card listing documents made from or settled against this one
 * (credit and debit notes, receipts, payments, deliveries). Nothing when empty.
 */
export function RelatedDocuments({
  title,
  numberLabel,
  basePath,
  rows,
  columns,
  currency,
}: {
  title: string;
  /** Header of the number column ("Receipt", "Credit note"). */
  numberLabel: string;
  /** Path the row's id is appended to, e.g. `/b/<id>/sales/receipts`. */
  basePath: string;
  rows: RelatedDocumentRow[];
  columns: Column[];
  /** Required with the "allocated" and "amount" columns. */
  currency?: string;
}) {
  const has = (column: Column) => columns.includes(column);
  return (
    <DetailsSection title={title} hidden={!rows.length}>
      <DetailsTable className="data-table min-w-table-sm">
        <thead>
          <tr>
            <th>{numberLabel}</th>
            <th>Date</th>
            {has("status") && <th>Status</th>}
            {has("reference") && <th>Reference</th>}
            {has("amount") && <th className="text-right!">Amount</th>}
            {has("allocated") && <th className="text-right!">Allocated</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td><Link href={`${basePath}/${row.id}`} className="tabular font-medium text-primary hover:underline">{row.number}</Link></td>
              <td>{formatDate(row.date)}</td>
              {has("status") && <td>{row.status ? <StatusBadge status={row.status} /> : "—"}</td>}
              {has("reference") && <td className="text-muted-foreground">{row.reference || "—"}</td>}
              {has("amount") && <td className="money text-right">{row.amountMinor != null && currency ? formatMoney(row.amountMinor, currency) : "—"}</td>}
              {has("allocated") && <td className="money text-right">{row.allocatedMinor != null && currency ? formatMoney(row.allocatedMinor, currency) : "—"}</td>}
            </tr>
          ))}
        </tbody>
      </DetailsTable>
    </DetailsSection>
  );
}
