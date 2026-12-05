import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requireModule } from "@/core/permissions/require-module";
import { formatMoney } from "@/core/format";
import { listCustomers } from "@/modules/customers/customer-service";
import { ProjectStatusBadge } from "@/modules/projects/project-status";
import { getProjectProfitability } from "@/modules/projects/project-view-service";
import { Select } from "@/components/ui/select";

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "draft", label: "Draft" },
  { value: "active", label: "Active" },
  { value: "on_hold", label: "On Hold" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];
import { BackLink } from "@/components/back-link";
import { listSavedReports } from "@/modules/reports/saved-report-service";
import { SavedReportToolbar } from "@/components/reports/saved-report-toolbar";


export default async function ProjectProfitabilityPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ dateFrom?: string; dateTo?: string; status?: string; customerId?: string; viewId?: string }> }) {
  const { businessId } = await params;
  const filters = await searchParams;
  const { user, access } = await requireModule(businessId, "reports");
  const customers = listCustomers(businessId, user.id);
  const rows = getProjectProfitability(businessId, user.id, filters);
  const savedViews = listSavedReports(businessId, user.id, "project_profitability");
  const totals = rows.reduce((sum, row) => ({ revenue: sum.revenue + row.revenue_minor, cost: sum.cost + row.cost_minor }), { revenue: 0, cost: 0 });
  return <div className="page-container"><BackLink href={`/b/${businessId}/reports`}>Reports</BackLink><div className="page-header flex flex-wrap items-start justify-between gap-4"><div><h1 className="page-title">Project Profitability</h1><p className="page-description">Revenue and cost from posted Income and Expense journal lines tagged to Projects.</p></div><SavedReportToolbar businessId={businessId} reportType="project_profitability" currentConfig={filters} savedViews={savedViews} activeViewId={filters.viewId} basePath={`/b/${businessId}/reports/project-profitability`} /></div><form className="mb-3 flex flex-wrap items-end gap-3"><label className="space-y-1 text-xs text-muted-foreground">Date from<Input name="dateFrom" type="date" defaultValue={filters.dateFrom} className="mt-1 w-40 text-foreground" /></label><label className="space-y-1 text-xs text-muted-foreground">Date to<Input name="dateTo" type="date" defaultValue={filters.dateTo} className="mt-1 w-40 text-foreground" /></label><label className="space-y-1 text-xs text-muted-foreground">Status<Select key={filters.status ?? ""} name="status" ariaLabel="Status" defaultValue={filters.status ?? ""} className="mt-1" options={STATUS_OPTIONS} /></label><label className="space-y-1 text-xs text-muted-foreground">Customer<Select searchable key={filters.customerId ?? ""} name="customerId" ariaLabel="Customer" defaultValue={filters.customerId ?? ""} className="mt-1" options={[{ value: "", label: "All customers" }, ...customers.map((customer) => ({ value: customer.id, label: customer.name }))]} /></label><Button type="submit" variant="secondary">Apply</Button></form>
    {rows.length ? <div className="data-panel overflow-x-auto"><table className="data-table min-w-table-xl"><thead><tr><th>Project</th><th>Customer</th><th>Status</th><th className="text-right!">Revenue</th><th className="text-right!">Cost</th><th className="text-right!">Gross Profit</th><th className="text-right!">Margin %</th></tr></thead><tbody>{rows.map((row) => { const profit = row.revenue_minor - row.cost_minor; const margin = row.revenue_minor ? (profit / row.revenue_minor) * 100 : null; return <tr key={row.id}><td><Link href={`/b/${businessId}/projects/${row.id}`} className="font-medium text-primary hover:underline"><span className="tabular">{row.code}</span><span className="ml-2 text-foreground">{row.name}</span></Link></td><td>{row.customer_name ?? "—"}</td><td><ProjectStatusBadge status={row.status} /></td><td className="money text-right">{formatMoney(row.revenue_minor, access.business.currency)}</td><td className="money text-right">{formatMoney(row.cost_minor, access.business.currency)}</td><td className={`money text-right font-medium ${profit < 0 ? "text-danger" : ""}`}>{formatMoney(profit, access.business.currency)}</td><td className="money text-right">{margin === null ? "—" : `${margin.toFixed(1)}%`}</td></tr>; })}</tbody><tfoot><tr className="border-t border-border-strong bg-surface font-semibold"><td className="h-11 px-3" colSpan={3}>Total</td><td className="money h-11 px-3 text-right">{formatMoney(totals.revenue, access.business.currency)}</td><td className="money h-11 px-3 text-right">{formatMoney(totals.cost, access.business.currency)}</td><td className="money h-11 px-3 text-right">{formatMoney(totals.revenue - totals.cost, access.business.currency)}</td><td className="money h-11 px-3 text-right">{totals.revenue ? `${(((totals.revenue - totals.cost) / totals.revenue) * 100).toFixed(1)}%` : "—"}</td></tr></tfoot></table></div> : <div className="rounded-lg border border-border bg-surface py-10 text-center"><p className="font-medium">No projects match these filters</p><p className="mt-1 text-sm text-muted-foreground">Adjust the date, status, or customer selection.</p></div>}
  </div>;
}
