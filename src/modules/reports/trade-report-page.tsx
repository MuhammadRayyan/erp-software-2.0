import { ReportDate, ReportFilter, ReportFilterBar } from "@/components/reports/report-filter-bar";
import type { ReactNode } from "react";
import { BackLink } from "@/components/back-link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ExpandableReportRows } from "@/components/reports/expandable-report-rows";
import { OpenableLink } from "@/components/reports/openable-link";
import { ReportDrilldownButton } from "@/components/reports/report-drilldown-button";
import { LaterEntries, ReportBody } from "@/components/reports/report-notes";
import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { ReportSortHeader } from "@/components/reports/report-sort-header";
import { SavedReportToolbar } from "@/components/reports/saved-report-toolbar";
import Link from "@/components/ui/link";
import { Select } from "@/components/ui/select";
import { formatMoney } from "@/core/format";
import { openableLinks } from "@/modules/accounting/services/source-links";
import { listCustomers } from "@/modules/customers/customer-service";
import { formatQuantityMicros } from "@/modules/inventory/inventory-format";
import { listProjects } from "@/modules/projects/project-service";
import type { DrilldownParams } from "./drilldown-service";
import { listSavedReports } from "./saved-report-service";
import { countLaterDocuments, getSalesByItem, getTradeByParty, ITEM_COLUMNS, PARTY_REPORTS, type ItemTradeRow, type PartyTradeRow, type ProfitLossCheck } from "./trade-report-service";

export type TradeReportQuery = { dateFrom?: string; dateTo?: string; projectId?: string; customerId?: string; sort?: string; dir?: string; viewId?: string };
type Props = { business: { id: string; currency: string }; modules: readonly string[]; userId: string; query: TradeReportQuery };

const TOTAL = "h-11 px-3";

/** Title, saved views, CSV and PDF, and the period and other filters of a report. `children`: its table. */
export function PeriodReportShell({ business, userId, report, title, query, filters, later, children }: Omit<Props, "modules"> & { report: "sales-by-customer" | "sales-by-item" | "purchases-by-supplier" | "cash-flow-statement"; title: string; filters?: ReactNode; /** Entries dated ahead, not counted. */ later: number; children: ReactNode }) {
  const reportType = report.replaceAll("-", "_") as Parameters<typeof SavedReportToolbar>[0]["reportType"];
  const { viewId, ...currentConfig } = query;
  return (
    <div className="page-container">
      <BackLink href={`/b/${business.id}/reports`}>Reports</BackLink>
      <PageHeader title={title}>
        <SavedReportToolbar businessId={business.id} reportType={reportType} currentConfig={currentConfig} savedViews={listSavedReports(business.id, userId, reportType)} activeViewId={viewId} basePath={`/b/${business.id}/reports/${report}`} />
        <ReportExportButtons businessId={business.id} report={report} />
      </PageHeader>
      <ReportFilterBar key={JSON.stringify(query)}>
        <ReportDate label="From" name="dateFrom" value={query.dateFrom} />
        <ReportDate label="To" name="dateTo" value={query.dateTo} />
        {filters}
        {query.sort ? <input type="hidden" name="sort" value={query.sort} /> : null}
        {query.dir ? <input type="hidden" name="dir" value={query.dir} /> : null}
      </ReportFilterBar>
      <ReportBody query={query}>
        {children}
        <LaterEntries count={later} />
      </ReportBody>
    </div>
  );
}

function ProjectFilter({ business, modules, userId, query }: Props) {
  if (!modules.includes("projects")) return null;
  const projects = listProjects(business.id, userId);
  if (!projects.length) return null;
  return <ReportFilter label="Project"><Select searchable name="projectId" ariaLabel="Project" defaultValue={query.projectId ?? ""} className="mt-1 min-w-48" options={[{ value: "", label: "All projects" }, ...projects.map((project) => ({ value: project.id, label: `${project.code} · ${project.name}` }))]} /></ReportFilter>;
}

const Amount = ({ minor, currency, className = "" }: { minor: number | null; currency: string; className?: string }) =>
  <td className={`money text-right ${className}`}>{minor ? formatMoney(minor, currency) : "—"}</td>;

function ProfitLossCheckTable({ check, currency, businessId, query }: { check: ProfitLossCheck | null; currency: string; businessId: string; query: TradeReportQuery }) {
  if (!check) return null;
  const period = new URLSearchParams(Object.entries({ dateFrom: query.dateFrom, dateTo: query.dateTo }).filter((entry): entry is [string, string] => Boolean(entry[1])));
  return (
    <section className="mt-4" aria-label="Check against the profit and loss">
      <div className="data-panel overflow-x-auto">
        <table className="data-table min-w-table-md">
          <thead><tr><th>Check against the profit and loss</th><th className="text-right!">Amount</th></tr></thead>
          <tbody>
            {check.rows.map((row) => <tr key={row.label}><td>{row.label}</td><td className="money text-right">{formatMoney(row.amountMinor, currency)}</td></tr>)}
            <tr className="font-semibold">
              <td><Link href={`/b/${businessId}/reports/profit-loss?${period}`} className="text-primary hover:underline">{check.total.label}</Link></td>
              <td className="money text-right">{formatMoney(check.total.amountMinor, currency)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Reports → Sales by customer and Purchases by supplier. */
export function PartyTradeReportPage({ report, ...props }: Props & { report: keyof typeof PARTY_REPORTS }) {
  const { business: { id: businessId, currency }, userId, query } = props;
  const { side, title, party, partyPath, columns } = PARTY_REPORTS[report];
  const links = openableLinks(businessId, userId);
  const { rows, totals, sort, check } = getTradeByParty(businessId, userId, side, query);
  const cells = (row: PartyTradeRow, drill?: DrilldownParams) => (
    <>
      <td className="tabular text-right">{row.invoices || "—"}</td>
      <Amount minor={row.netMinor} currency={currency} />
      <Amount minor={row.creditMinor} currency={currency} />
      <td className="money text-right">{drill ? <ReportDrilldownButton businessId={businessId} currency={currency} label={formatMoney(row.afterMinor, currency)} query={drill} /> : formatMoney(row.afterMinor, currency)}</td>
      <Amount minor={row.vatMinor} currency={currency} />
      <Amount minor={row.totalMinor} currency={currency} className="in-[tbody]:font-medium" />
    </>
  );
  return (
    <PeriodReportShell {...props} report={report} title={title} later={countLaterDocuments(businessId, userId, side, query)} filters={<ProjectFilter {...props} />}>
      {rows.length ? (
        <div className="data-panel overflow-x-auto">
          <table className="data-table min-w-table-xl">
            <thead><tr>
              <ReportSortHeader column="name" label={party} sort={sort} numeric={false} />
              {columns.map(([key, label]) => <ReportSortHeader key={key} column={key} label={label} sort={sort} />)}
            </tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td><OpenableLink href={links.page(`${partyPath}/${row.id}`)} className="font-medium">{row.name}</OpenableLink></td>
                  {cells(row, { kind: side, partyId: row.id, projectId: query.projectId, dateFrom: query.dateFrom, dateTo: query.dateTo })}
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="border-t border-border-strong bg-surface font-semibold"><td className={TOTAL}>Total</td>{cells(totals)}</tr></tfoot>
          </table>
        </div>
      ) : <EmptyState title={`No ${side} in this period`} />}
      <ProfitLossCheckTable check={check} currency={currency} businessId={businessId} query={query} />
    </PeriodReportShell>
  );
}

/** Reports → Sales by item. Lines without an item are one row that opens to their descriptions, or the whole list when nothing sold has an item. */
export function SalesByItemReportPage(props: Props) {
  const { business: { id: businessId, currency }, userId, query } = props;
  const { items, freeText, totals, sort, check } = getSalesByItem(businessId, userId, { ...query, partyId: query.customerId });
  const cells = (row: Pick<ItemTradeRow, "netMinor" | "creditMinor" | "afterMinor"> & Partial<ItemTradeRow>, drill?: DrilldownParams) => (
    <>
      <td className="tabular text-right">{row.quantityMicros ? `${formatQuantityMicros(row.quantityMicros)} ${row.unitName ?? ""}`.trim() : "—"}</td>
      <Amount minor={row.averageMinor ?? null} currency={currency} />
      <Amount minor={row.netMinor} currency={currency} />
      <Amount minor={row.creditMinor} currency={currency} />
      <td className="money text-right in-[tbody]:font-medium">{drill ? <ReportDrilldownButton businessId={businessId} currency={currency} label={formatMoney(row.afterMinor, currency)} query={drill} /> : formatMoney(row.afterMinor, currency)}</td>
    </>
  );
  const drill = (what: { itemId: string } | { text: string }): DrilldownParams => ({ kind: "sales", ...what, partyId: query.customerId, projectId: query.projectId, dateFrom: query.dateFrom, dateTo: query.dateTo });
  const nested = items.length > 0;
  const descriptions = freeText.rows.map((row) => <tr key={row.id}><td className={nested ? "pl-8!" : ""}>{row.name}</td>{cells(row, drill({ text: row.id }))}</tr>);
  return (
    <PeriodReportShell {...props} report="sales-by-item" title="Sales by item" later={countLaterDocuments(businessId, userId, "sales", { ...query, partyId: query.customerId })} filters={<>
      <ReportFilter label="Customer"><Select searchable name="customerId" ariaLabel="Customer" defaultValue={query.customerId ?? ""} className="mt-1 min-w-48" options={[{ value: "", label: "All customers" }, ...listCustomers(businessId, userId).map((customer) => ({ value: customer.id, label: customer.name }))]} /></ReportFilter>
      <ProjectFilter {...props} />
    </>}>
      {items.length || descriptions.length ? (
        <div className="data-panel overflow-x-auto">
          <table className="data-table min-w-table-xl">
            <thead><tr>
              <ReportSortHeader column="name" label={nested ? "Item" : "Description"} sort={sort} numeric={false} />
              {ITEM_COLUMNS.map(([key, label]) => <ReportSortHeader key={key} column={key} label={label} sort={sort} />)}
            </tr></thead>
            <tbody>
              {items.map((row) => <tr key={row.id}><td><span className="font-medium">{row.name}</span>{row.sku ? <span className="ml-2 text-xs text-muted-foreground">{row.sku}</span> : null}</td>{cells(row, drill({ itemId: row.id }))}</tr>)}
              {nested && descriptions.length ? <ExpandableReportRows label="No item" cells={cells(freeText)}>{descriptions}</ExpandableReportRows> : descriptions}
            </tbody>
            <tfoot><tr className="border-t border-border-strong bg-surface font-semibold"><td className={TOTAL}>Total</td>{cells(totals)}</tr></tfoot>
          </table>
        </div>
      ) : <EmptyState title="No sales in this period" />}
      <ProfitLossCheckTable check={check} currency={currency} businessId={businessId} query={query} />
    </PeriodReportShell>
  );
}
