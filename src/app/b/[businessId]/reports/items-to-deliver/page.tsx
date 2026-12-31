import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate } from "@/core/format";
import { getItemsToDeliverReport } from "@/modules/inventory/inventory-report-service";
import { formatQuantityMicros } from "@/modules/inventory/inventory-valuation";
import { BackLink } from "@/components/back-link";

export default async function ItemsToDeliverPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params; const { user, access } = await requireModule(businessId, "inventory");
  if (!access.modules.includes("inventory")) redirect(`/b/${businessId}/forbidden?module=inventory`);
  const rows = getItemsToDeliverReport(businessId, user.id);
  return <div className="page-container"><BackLink href={`/b/${businessId}/reports`}>Reports</BackLink><PageHeader title="Items to deliver"><ReportExportButtons businessId={businessId} report="items-to-deliver" /></PageHeader>{rows.length ? <div className="data-panel overflow-x-auto"><table className="data-table min-w-table-xl"><thead><tr><th>Document</th><th>Customer</th><th>Item</th><th className="text-right!">Required</th><th className="text-right!">Delivered</th><th className="text-right!">Remaining</th><th>Expected</th></tr></thead><tbody>{rows.map((row) => <tr key={row.line_id}><td><Link href={`/b/${businessId}/sales/${row.source === "order" ? "orders" : "invoices"}/${row.document_id}`} className="tabular font-medium text-primary hover:underline">{row.document_number}</Link></td><td>{row.party_name}</td><td>{row.sku ? `${row.sku} · ` : ""}{row.item_name}</td><td className="money text-right">{formatQuantityMicros(row.quantity_micros)} {row.unit_name}</td><td className="money text-right">{formatQuantityMicros(row.done_micros)}</td><td className="money text-right font-medium">{formatQuantityMicros(row.left_micros)}</td><td>{row.expected_date ? formatDate(row.expected_date) : "—"}</td></tr>)}</tbody></table></div> : <EmptyState title="Nothing is waiting to be delivered" description="Ordered or invoiced items not yet delivered appear here." />}</div>;
}
