import Link from "@/components/ui/link";
import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney } from "@/core/format";
import { showsOrderInvoicing } from "@/modules/documents/engine/order-invoicing-math";

/** Orders made from a quote, with how far each is invoiced (the same figures as the order list). */
export function LinkedOrders({
  businessId,
  side,
  rows,
}: {
  businessId: string;
  side: "sales" | "purchases";
  rows: { id: string; order_number: string; date: string; status: string; total_minor: number; currency_code: string; invoicing_status: string; invoiced_minor: number }[];
}) {
  if (!rows.length) return null;
  const title = side === "purchases" ? "Purchase orders" : "Sales orders";
  const basePath = side === "purchases" ? "/purchases/orders" : "/sales/orders";
  return (
    <section className="mt-8 border-t border-border pt-5" aria-label={title}>
      <h2 className="text-sm font-semibold">{title}</h2>
      <div className="mt-3 overflow-x-auto rounded-md border border-border">
        <table className="data-table">
          <thead><tr><th>Order</th><th>Date</th><th>Status</th><th>Invoicing</th><th className="text-right!">Total</th><th className="text-right!">Invoiced</th></tr></thead>
          <tbody>
            {rows.map((row) => {
              const shown = showsOrderInvoicing(row.status);
              return (
                <tr key={row.id}>
                  <td><Link href={`/b/${businessId}${basePath}/${row.id}`} className="tabular font-medium text-primary hover:underline">{row.order_number}</Link></td>
                  <td>{formatDate(row.date)}</td>
                  <td><StatusBadge status={row.status} /></td>
                  <td>{shown ? <StatusBadge status={row.invoicing_status} /> : "—"}</td>
                  <td className="money text-right">{formatMoney(row.total_minor, row.currency_code)}</td>
                  <td className="money text-right">{shown ? formatMoney(row.invoiced_minor, row.currency_code) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
