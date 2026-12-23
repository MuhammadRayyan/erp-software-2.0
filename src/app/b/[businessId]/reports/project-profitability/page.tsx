import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requireModule } from "@/core/permissions/require-module";
import { formatMoney } from "@/core/format";
import { listCustomers } from "@/modules/customers/customer-service";
import { ProjectStatusBadge } from "@/modules/projects/project-status";
import { listProjects } from "@/modules/projects/project-service";
import { getProjectProfitability } from "@/modules/projects/project-view-service";
import { Select } from "@/components/ui/select";

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "draft", label: "Draft" },
  { value: "active", label: "Active" },
  { value: "on_hold", label: "On hold" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];
import { BackLink } from "@/components/back-link";
import { listSavedReports } from "@/modules/reports/saved-report-service";
import { SavedReportToolbar } from "@/components/reports/saved-report-toolbar";
import { Label } from "@/components/ui/label";


export default async function ProjectProfitabilityPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ dateFrom?: string; dateTo?: string; status?: string; customerId?: string; projectId?: string; viewId?: string }> }) {
  const { businessId } = await params;
  const filters = await searchParams;
  const { user, access } = await requireModule(businessId, "reports");
  const customers = listCustomers(businessId, user.id);
  const projects = listProjects(businessId, user.id);
  const rows = getProjectProfitability(businessId, user.id, filters);
  const savedViews = listSavedReports(businessId, user.id, "project_profitability");
  const totals = rows.reduce((sum, row) => ({ revenue: sum.revenue + row.revenue_minor, cost: sum.cost + row.cost_minor }), { revenue: 0, cost: 0 });
  return <div className="page-container"><BackLink href={`/b/${businessId}/reports`}>Reports</BackLink><PageHeader title="Project profitability"><SavedReportToolbar businessId={businessId} reportType="project_profitability" currentConfig={filters} savedViews={savedViews} activeViewId={filters.viewId} basePath={`/b/${businessId}/reports/project-profitability`} /><ReportExportButtons businessId={businessId} report="project-profitability" /></PageHeader><form className="mb-3 flex flex-wrap items-end gap-3"><Label className="space-y-1 text-xs font-normal text-muted-foreground">Date from<Input name="dateFrom" type="date" defaultValue={filters.dateFrom} className="mt-1 w-40 text-foreground" /></Label><Label className="space-y-1 text-xs font-normal text-muted-foreground">Date to<Input name="dateTo" type="date" defaultValue={filters.dateTo} className="mt-1 w-40 text-foreground" /></Label><Label className="space-y-1 text-xs font-normal text-muted-foreground">Status<Select key={filters.status ?? ""} name="status" ariaLabel="Status" defaultValue={filters.status ?? ""} className="mt-1" options={STATUS_OPTIONS} /></Label><Label className="space-y-1 text-xs font-normal text-muted-foreground">Customer<Select searchable key={filters.customerId ?? ""} name="customerId" ariaLabel="Customer" defaultValue={filters.customerId ?? ""} className="mt-1" options={[{ value: "", label: "All customers" }, ...customers.map((customer) => ({ value: customer.id, label: customer.name }))]} /></Label><Label className="space-y-1 text-xs font-normal text-muted-foreground">Project<Select searchable key={filters.projectId ?? ""} name="projectId" ariaLabel="Project" defaultValue={filters.projectId ?? ""} className="mt-1 min-w-48" options={[{ value: "", label: "All projects" }, ...projects.map((project) => ({ value: project.id, label: `${project.code} · ${project.name}` }))]} /></Label><Button type="submit" variant="secondary">Apply</Button></form>
    {rows.length ? <div className="data-panel overflow-x-auto"><table className="data-table min-w-table-xl"><thead><tr><th>Project</th><th>Customer</th><th>Status</th><th className="text-right!">Revenue</th><th className="text-right!">Cost</th><th className="text-right!">Gross profit</th><th className="text-right!">Margin %</th></tr></thead><tbody>{rows.map((row) => { const profit = row.revenue_minor - row.cost_minor; const margin = row.revenue_minor ? (profit / row.revenue_minor) * 100 : null; return <tr key={row.id}><td><Link href={`/b/${businessId}/projects/${row.id}`} className="font-medium text-primary hover:underline"><span className="tabular">{row.code}</span><span className="ml-2 text-foreground">{row.name}</span></Link></td><td>{row.customer_name ?? "—"}</td><td><ProjectStatusBadge status={row.status} /></td><td className="money text-right">{formatMoney(row.revenue_minor, access.business.currency)}</td><td className="money text-right">{formatMoney(row.cost_minor, access.business.currency)}</td><td className={`money text-right font-medium ${profit < 0 ? "text-danger" : ""}`}>{formatMoney(profit, access.business.currency)}</td><td className="money text-right">{margin === null ? "—" : `${margin.toFixed(1)}%`}</td></tr>; })}</tbody><tfoot><tr className="border-t border-border-strong bg-surface font-semibold"><td className="h-11 px-3" colSpan={3}>Total</td><td className="money h-11 px-3 text-right">{formatMoney(totals.revenue, access.business.currency)}</td><td className="money h-11 px-3 text-right">{formatMoney(totals.cost, access.business.currency)}</td><td className="money h-11 px-3 text-right">{formatMoney(totals.revenue - totals.cost, access.business.currency)}</td><td className="money h-11 px-3 text-right">{totals.revenue ? `${(((totals.revenue - totals.cost) / totals.revenue) * 100).toFixed(1)}%` : "—"}</td></tr></tfoot></table></div> : <EmptyState title="No projects match these filters" description="Adjust the date, status, customer or project selection." />}
  </div>;
}
