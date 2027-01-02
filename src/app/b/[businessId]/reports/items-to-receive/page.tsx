import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate } from "@/core/format";
import { getItemsToReceiveReport } from "@/modules/inventory/inventory-report-service";
import { formatQuantityMicros } from "@/modules/inventory/inventory-valuation";
import { BackLink } from "@/components/back-link";

export default async function ItemsToReceivePage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params; const { user, access } = await requireModule(businessId, "inventory");
  if (!access.modules.includes("inventory")) redirect(`/b/${businessId}/forbidden?module=inventory`);
  const rows = getItemsToReceiveReport(businessId, user.id);
  return <div className="page-container"><BackLink href={`/b/${businessId}/reports`}>Reports</BackLink><PageHeader title="Items to receive"><ReportExportButtons businessId={businessId} report="items-to-receive" /></PageHeader>{rows.length ? <div className="data-panel overflow-x-auto"><table className="data-table min-w-table-xl"><thead><tr><th>Document</th><th>Supplier</th><th>Item</th><th className="text-right!">Ordered</th><th className="text-right!">Received</th><th className="text-right!">Remaining</th><th>Expected</th></tr></thead><tbody>{rows.map((row) => <tr key={row.line_id}><td><Link href={`/b/${businessId}/purchases/${row.source === "order" ? "orders" : "invoices"}/${row.document_id}`} className="tabular font-medium text-primary hover:underline">{row.document_number}</Link></td><td>{row.party_name}</td><td>{row.sku ? `${row.sku} · ` : ""}{row.item_name}</td><td className="money text-right">{formatQuantityMicros(row.quantity_micros)} {row.unit_name}</td><td className="money text-right">{formatQuantityMicros(row.done_micros)}</td><td className="money text-right font-medium">{formatQuantityMicros(row.left_micros)}</td><td>{row.expected_date ? formatDate(row.expected_date) : "—"}</td></tr>)}</tbody></table></div> : <EmptyState title="Nothing is waiting to be received" description="Ordered or billed items not yet received appear here." />}</div>;
}
