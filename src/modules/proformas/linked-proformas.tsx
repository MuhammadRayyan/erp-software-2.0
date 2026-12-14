import Link from "@/components/ui/link";
import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney } from "@/core/format";
import { proformaRequestLabel, type ProformaRequestMode } from "./proforma-math";

/** Pro formas made for an order or a quote: listed there for reference (they never count towards it). */
export function LinkedProformas({
  businessId,
  side,
  rows,
}: {
  businessId: string;
  side: "sales" | "purchases";
  rows: { id: string; proforma_number: string; proforma_date: string; document_status: string; request_mode: ProformaRequestMode; request_value: string; request_total_minor: number; currency_code: string }[];
}) {
  if (!rows.length) return null;
  const supplier = side === "purchases";
  const title = supplier ? "Supplier pro formas" : "Pro forma invoices";
  const basePath = supplier ? "/purchases/proformas" : "/sales/proformas";
  return (
    <section className="mt-8 border-t border-border pt-5" aria-label={title}>
      <h2 className="text-sm font-semibold">{title}</h2>
      <div className="mt-3 overflow-x-auto rounded-md border border-border">
        <table className="data-table">
          <thead><tr><th>Pro forma</th><th>Date</th><th>Asked for</th><th>Status</th><th className="text-right!">Amount</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td><Link href={`/b/${businessId}${basePath}/${row.id}`} className="tabular font-medium text-primary hover:underline">{row.proforma_number}</Link></td>
                <td>{formatDate(row.proforma_date)}</td>
                <td>{proformaRequestLabel({ mode: row.request_mode, value: row.request_value }) || "Full amount"}</td>
                <td><StatusBadge status={row.document_status} label={supplier && row.document_status === "sent" ? "Recorded" : undefined} /></td>
                <td className="money text-right">{formatMoney(row.request_total_minor, row.currency_code)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
