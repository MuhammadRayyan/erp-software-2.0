import Link from "@/components/ui/link";
import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney } from "@/core/format";
import type { RelatedSalesInvoice } from "@/modules/sales-invoices/related-invoices";
import { DetailsSection, DetailsTable } from "./document-details";

/**
 * "Related invoices" on the sales order page and "Invoices" on the quote page
 * (`showOrder`: every invoice of the quote, with the order it came through):
 * each live invoice with its payment and what is still due. Nothing without invoices.
 */
export function RelatedSalesInvoices({ businessId, rows, showOrder = false }: { businessId: string; rows: RelatedSalesInvoice[]; showOrder?: boolean }) {
  return (
    <DetailsSection title={showOrder ? "Invoices" : "Related invoices"} hidden={!rows.length}>
          <DetailsTable className="data-table min-w-table-lg">
            <thead><tr><th>Invoice</th>{showOrder ? <th>Order</th> : null}<th>Date</th><th>Status</th><th>Payment</th>{showOrder ? null : <th className="text-right!">Excl. VAT</th>}<th className="text-right!">Total</th><th className="text-right!">Balance due</th></tr></thead>
            <tbody>
              {rows.map((invoice) => (
                <tr key={invoice.id}>
                  <td><Link href={`/b/${businessId}/sales/invoices/${invoice.id}`} className="tabular font-medium text-primary hover:underline">{invoice.invoice_number}</Link></td>
                  {showOrder ? (
                    <td>{invoice.order_id && invoice.order_number ? <Link href={`/b/${businessId}/sales/orders/${invoice.order_id}`} className="tabular text-primary hover:underline">{invoice.order_number}</Link> : "—"}</td>
                  ) : null}
                  <td>{formatDate(invoice.invoice_date)}</td>
                  <td><StatusBadge status={invoice.document_status} /></td>
                  <td>{invoice.payment_status ? <StatusBadge status={invoice.payment_status} /> : "—"}</td>
                  {showOrder ? null : <td className="money text-right">{formatMoney(invoice.subtotal_minor, invoice.currency_code)}</td>}
                  <td className="money text-right">{formatMoney(invoice.total_minor, invoice.currency_code)}</td>
                  <td className="money text-right">{invoice.balance_minor === null ? "—" : formatMoney(invoice.balance_minor, invoice.currency_code)}</td>
                </tr>
              ))}
            </tbody>
          </DetailsTable>
    </DetailsSection>
  );
}
