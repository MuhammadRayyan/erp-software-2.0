import { openWithPeriod } from "@/modules/reports/report-start";
import { maySeeCosts } from "@/modules/inventory/item-costs";
import { ReportFilter, ReportFilterBar } from "@/components/reports/report-filter-bar";
import { ReportPeriod } from "@/components/reports/report-period";
import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { listProjects } from "@/modules/projects/project-service";
import { listStockItems } from "@/modules/inventory/inventory-item-service";
import { listInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { getInventoryMovementReport } from "@/modules/inventory/inventory-report-service";
import { formatQuantityMicros, MOVEMENT_TYPE_LABELS, movementTypeLabel } from "@/modules/inventory/inventory-format";
import { Select } from "@/components/ui/select";
import { ReportBody } from "@/components/reports/report-notes";
import { BackLink } from "@/components/back-link";

function sourceHref(businessId: string, sourceType: string, sourceId: string) { if (sourceType.startsWith("goods_receipt")) return `/b/${businessId}/purchases/goods-receipts/${sourceId}`; if (sourceType.startsWith("delivery_note")) return `/b/${businessId}/sales/delivery-notes/${sourceId}`; if (sourceType.startsWith("stock_adjustment")) return `/b/${businessId}/inventory/adjustments/${sourceId}`; return null; }

export default async function InventoryMovementPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ dateFrom?: string; dateTo?: string; itemId?: string; locationId?: string; movementType?: string; projectId?: string }> }) {
  const { businessId } = await params; const filters = await searchParams;
  const { user, access } = await requireModule(businessId, "inventory");
  openWithPeriod(access.business, user.id, "inventory-movement", filters);
  if (!access.modules.includes("inventory")) redirect(`/b/${businessId}/forbidden?module=inventory`);
  const items = listStockItems(businessId, user.id, filters.itemId); const locations = listInventoryLocations(businessId, user.id); const usesLocations = locations.length > 1; const projects = listProjects(businessId, user.id);
  const costs = maySeeCosts(businessId, user.id);
  const rows = getInventoryMovementReport(businessId, user.id, filters);
  return <div className="page-container"><BackLink href={`/b/${businessId}/reports`}>Reports</BackLink><PageHeader title="Stock movement"><ReportExportButtons businessId={businessId} report="inventory-movement" /></PageHeader>
    <ReportFilterBar><ReportPeriod from={filters.dateFrom} to={filters.dateTo} /><ReportFilter label="Item"><Select searchable key={filters.itemId ?? ""} name="itemId" ariaLabel="Item" defaultValue={filters.itemId ?? ""} className="mt-1 min-w-52" options={[{ value: "", label: "All items" }, ...items.map((item) => ({ value: String(item.id), label: `${String(item.sku ?? "No SKU")} · ${String(item.name)}` }))]} /></ReportFilter>{usesLocations && <ReportFilter label="Location"><Select searchable key={filters.locationId ?? ""} name="locationId" ariaLabel="Location" defaultValue={filters.locationId ?? ""} className="mt-1 min-w-44" options={[{ value: "", label: "All locations" }, ...locations.map((location) => ({ value: String(location.id), label: String(location.code) }))]} /></ReportFilter>}<ReportFilter label="Type"><Select key={filters.movementType ?? ""} name="movementType" ariaLabel="Type" defaultValue={filters.movementType ?? ""} className="mt-1 min-w-44" options={[{ value: "", label: "All types" }, ...Object.entries(MOVEMENT_TYPE_LABELS).map(([value, label]) => ({ value, label }))]} /></ReportFilter><ReportFilter label="Project"><Select searchable key={filters.projectId ?? ""} name="projectId" ariaLabel="Project" defaultValue={filters.projectId ?? ""} className="mt-1 min-w-48" options={[{ value: "", label: "All projects" }, ...projects.map((project) => ({ value: project.id, label: `${project.code} · ${project.name}` }))]} /></ReportFilter></ReportFilterBar>
    <ReportBody query={filters}>{rows.length ? <div className="data-panel overflow-x-auto"><table className="data-table min-w-table-2xl"><thead><tr><th>Date</th><th>Item</th><th>Type</th><th>Reference</th>{usesLocations && <th>Location</th>}<th className="text-right!">Qty in</th><th className="text-right!">Qty out</th><th className="text-right!">Running qty</th>{costs && <th className="text-right!">Value</th>}<th>Project</th></tr></thead><tbody>{rows.map((row) => { const quantity = Number(row.quantity_delta_micros); const href = sourceHref(businessId, String(row.source_type), String(row.source_id)); return <tr key={String(row.id)}><td>{formatDate(String(row.date))}</td><td><Link href={`/b/${businessId}/inventory/items/${String(row.item_id)}`} className="font-medium text-primary hover:underline">{String(row.item_name)}</Link><span className="ml-1 text-xs text-muted-foreground">{String(row.unit_name)}</span></td><td>{movementTypeLabel(String(row.movement_type), String(row.source_type))}</td><td>{href ? <Link href={href} className="tabular font-medium text-primary hover:underline">{String(row.description ?? row.source_id)}</Link> : String(row.description ?? "—")}</td>{usesLocations && <td>{String(row.location_code)}</td>}<td className="money text-right">{quantity > 0 ? formatQuantityMicros(quantity) : "—"}</td><td className="money text-right">{quantity < 0 ? formatQuantityMicros(-quantity) : "—"}</td><td className="money text-right font-medium">{formatQuantityMicros(Number(row.running_quantity_micros))}</td>{costs && <td className="money text-right">{formatMoney(Number(row.value_delta_minor), access.business.currency)}</td>}<td>{row.project_name ? `${String(row.project_code)} · ${String(row.project_name)}` : "—"}</td></tr>; })}</tbody></table></div> : <EmptyState title="No inventory movement matches these filters" description="Goods receipts, deliveries and adjustments appear here." />}</ReportBody>
  </div>;
}
