import { ReportFilter, ReportFilterBar } from "@/components/reports/report-filter-bar";
import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { formatMoney } from "@/core/format";
import { listInventoryItems } from "@/modules/inventory/inventory-item-service";
import { listInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { getStockOnHandReport } from "@/modules/inventory/inventory-report-service";
import { formatQuantityMicros, formatUnitCostMicros } from "@/modules/inventory/inventory-valuation";
import { maySeeCosts } from "@/modules/inventory/item-costs";
import { Select } from "@/components/ui/select";
import { BackLink } from "@/components/back-link";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { EmptyState } from "@/components/empty-state";


export default async function StockOnHandPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ itemId?: string; locationId?: string; active?: string }> }) {
  const { businessId } = await params; const filters = await searchParams;
  const { user, access } = await requireModule(businessId, "inventory");
  if (!access.modules.includes("inventory")) redirect(`/b/${businessId}/forbidden?module=inventory`);
  const items = listInventoryItems(businessId, user.id, { withOutstanding: false }); const locations = listInventoryLocations(businessId, user.id); const usesLocations = locations.length > 1;
  const costs = maySeeCosts(businessId, user.id);
  const rows = getStockOnHandReport(businessId, user.id, { itemId: filters.itemId, locationId: filters.locationId, activeOnly: filters.active === "1" });
  return <div className="page-container"><BackLink href={`/b/${businessId}/reports`}>Reports</BackLink><PageHeader title="Stock on hand"><ReportExportButtons businessId={businessId} report="stock-on-hand" /></PageHeader>
    <ReportFilterBar><ReportFilter label="Item"><Select searchable key={filters.itemId ?? ""} name="itemId" ariaLabel="Item" defaultValue={filters.itemId ?? ""} className="mt-1 min-w-56" options={[{ value: "", label: "All items" }, ...items.map((item) => ({ value: String(item.id), label: `${String(item.sku ?? "No SKU")} · ${String(item.name)}` }))]} /></ReportFilter>{usesLocations && <ReportFilter label="Location"><Select searchable key={filters.locationId ?? ""} name="locationId" ariaLabel="Location" defaultValue={filters.locationId ?? ""} className="mt-1 min-w-48" options={[{ value: "", label: "All locations" }, ...locations.map((location) => ({ value: String(location.id), label: `${String(location.code)} · ${String(location.name)}` }))]} /></ReportFilter>}<CheckboxField name="active" value="1" defaultChecked={filters.active === "1"} label="Active only" className="h-9 items-center rounded-md border border-border bg-surface-raised px-3" /></ReportFilterBar>
    {rows.length ? <div className="data-panel overflow-x-auto"><table className="data-table min-w-table-xl"><thead><tr><th>Item</th><th>SKU</th>{usesLocations && <th>Location</th>}<th className="text-right!">Quantity</th>{costs && <><th className="text-right!">Average cost</th><th className="text-right!">Inventory value</th></>}</tr></thead><tbody>{rows.map((row) => <tr key={`${row.item_id}-${row.location_id}`}><td><Link href={`/b/${businessId}/inventory/items/${row.item_id}`} className="font-medium text-primary hover:underline">{row.item_name}</Link></td><td className="tabular text-muted-foreground">{row.sku ?? "—"}</td>{usesLocations && <td>{row.location_code} · {row.location_name}</td>}<td className="money text-right">{formatQuantityMicros(row.quantity_micros)} {row.unit_name}</td>{costs && <><td className="money text-right">{formatUnitCostMicros(row.average_unit_cost_micros, access.business.currency)}</td><td className="money text-right">{formatMoney(row.value_minor, access.business.currency)}</td></>}</tr>)}</tbody></table></div> : <EmptyState title="No stock matches these filters" description="Stock appears here once you receive, deliver or adjust items." />}
  </div>;
}
