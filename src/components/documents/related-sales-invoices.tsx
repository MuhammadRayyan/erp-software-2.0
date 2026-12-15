import Link from "@/components/ui/link";
import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney } from "@/core/format";
import type { RelatedSalesInvoice } from "@/modules/sales-invoices/related-invoices";

/**
 * "Related invoices" on the sales order and quote pages: each live invoice
 * with its payment and what is still due. Without invoices it shows
 * `emptyText`, or nothing at all when none is given.
 */
export function RelatedSalesInvoices({ businessId, rows, emptyText }: { businessId: string; rows: RelatedSalesInvoice[]; emptyText?: string }) {
  if (!rows.length && !emptyText) return null;
  return (
    <section className="mt-8 border-t border-border pt-5">
      <h2 className="text-sm font-semibold">Related invoices</h2>
      {rows.length ? (
        <div className="mt-3 overflow-x-auto rounded-md border border-border">
          <table className="data-table min-w-table-lg">
            <thead><tr><th>Invoice</th><th>Date</th><th>Status</th><th>Payment</th><th className="text-right!">Excl. VAT</th><th className="text-right!">Total</th><th className="text-right!">Balance due</th></tr></thead>
            <tbody>
              {rows.map((invoice) => (
                <tr key={invoice.id}>
                  <td><Link href={`/b/${businessId}/sales/invoices/${invoice.id}`} className="tabular font-medium text-primary hover:underline">{invoice.invoice_number}</Link></td>
                  <td>{formatDate(invoice.invoice_date)}</td>
                  <td><StatusBadge status={invoice.document_status} /></td>
                  <td>{invoice.payment_status ? <StatusBadge status={invoice.payment_status} /> : "—"}</td>
                  <td className="money text-right">{formatMoney(invoice.subtotal_minor, invoice.currency_code)}</td>
                  <td className="money text-right">{formatMoney(invoice.total_minor, invoice.currency_code)}</td>
                  <td className="money text-right">{invoice.balance_minor === null ? "—" : formatMoney(invoice.balance_minor, invoice.currency_code)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">{emptyText}</p>
      )}
    </section>
  );
}
