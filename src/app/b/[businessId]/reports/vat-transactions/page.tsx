import { ReportBody } from "@/components/reports/report-notes";
import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { PageHeader } from "@/components/page-header";
import { BackLink } from "@/components/back-link";
import Link from "@/components/ui/link";
import { Download, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import {
  emirateLabels,
  emirates,
  taxDirectionLabels,
  vatCategories,
  vatCategoryLabels,
  type Emirate,
  type VatCategory,
} from "@/modules/tax/uae-vat-config";
import { getVatDetailFilterOptions, getVatTransactionDetail, NO_EMIRATE, vatDetailTotals } from "@/modules/tax/vat-report-service";
import { listSavedReports } from "@/modules/reports/saved-report-service";
import { SavedReportToolbar } from "@/components/reports/saved-report-toolbar";
import { openableLinks } from "@/modules/accounting/services/source-links";
import { Select } from "@/components/ui/select";
import { ListPagination } from "@/components/list-pagination";
import { pageRows, REPORT_PAGE_SIZE } from "@/lib/page-rows";

const VAT_SOURCE_OPTIONS = [
  { value: "", label: "All documents" },
  { value: "sales_invoice", label: "Sales invoice" },
  { value: "sales_credit_note", label: "Sales credit note" },
  { value: "purchase_invoice", label: "Purchase invoice" },
  { value: "debit_note", label: "Debit note" },
  { value: "bank_transaction", label: "Bank transaction" },
];

export default async function VatTransactionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { businessId } = await params;
  const { page, pageSize, ...query } = await searchParams;
  const { user, access } = await requireModule(businessId, "financials");
  const found = getVatTransactionDetail(businessId, user.id, query);
  const totals = vatDetailTotals(found);
  const { rows, info, searchParams: pageParams } = pageRows(found, { ...query, page, pageSize });
  const links = openableLinks(businessId, user.id);
  const options = getVatDetailFilterOptions(businessId, user.id);
  const savedViews = listSavedReports(businessId, user.id, "vat_transactions");
  const detailQuery = new URLSearchParams(
    Object.entries(query).filter((entry): entry is [string, string] => Boolean(entry[1])),
  ).toString();
  const backHref = query.periodId
    ? `/b/${businessId}/tax/vat/periods/${query.periodId}`
    : `/b/${businessId}/reports`;

  return <div className="page-container">
    <BackLink href={backHref}>Back</BackLink>
    <PageHeader title="VAT transaction detail">
      <div className="flex flex-wrap items-center gap-2">
        <SavedReportToolbar
          businessId={businessId}
          reportType="vat_transactions"
          currentConfig={query}
          savedViews={savedViews}
          activeViewId={query.viewId}
          basePath={`/b/${businessId}/reports/vat-transactions`}
        />
        <Button permission={"export"} asChild variant="secondary">
          <a href={`/api/businesses/${businessId}/tax/vat/export?type=detail&${detailQuery}`}>
            <Download className="size-4" /> Export CSV
          </a>
        </Button>
        <ReportExportButtons businessId={businessId} report="vat-transactions" csv={false} />
      </div>
    </PageHeader>

    <form method="get" autoComplete="off" className="report-filters mb-5 rounded-lg border border-border bg-surface-raised p-4">
      {query.bucket && <input type="hidden" name="bucket" value={query.bucket} />}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1"><Label htmlFor="periodId">VAT period</Label><Select searchable key={query.periodId ?? ""} id="periodId" name="periodId" ariaLabel="VAT period" defaultValue={query.periodId ?? ""} options={[{ value: "", label: "Custom / all dates" }, ...options.periods.map((period) => ({ value: period.id, label: period.period_reference }))]} /></div>
        <div className="space-y-1"><Label htmlFor="dateFrom">Tax date from</Label><Input id="dateFrom" name="dateFrom" type="date" defaultValue={query.dateFrom ?? ""} /></div>
        <div className="space-y-1"><Label htmlFor="dateTo">Tax date to</Label><Input id="dateTo" name="dateTo" type="date" defaultValue={query.dateTo ?? ""} /></div>
        <div className="space-y-1"><Label htmlFor="taxCodeId">Tax code</Label><Select searchable key={query.taxCodeId ?? ""} id="taxCodeId" name="taxCodeId" ariaLabel="Tax code" defaultValue={query.taxCodeId ?? ""} options={[{ value: "", label: "All tax codes" }, ...options.taxCodes.map((code) => ({ value: code.id, label: code.name }))]} /></div>
        <div className="space-y-1"><Label htmlFor="category">Category</Label><Select key={query.category ?? ""} id="category" name="category" ariaLabel="Category" defaultValue={query.category ?? ""} options={[{ value: "", label: "All categories" }, ...vatCategories.map((category) => ({ value: category, label: vatCategoryLabels[category] }))]} /></div>
        <div className="space-y-1"><Label htmlFor="direction">Sales or purchases</Label><Select key={query.direction ?? ""} id="direction" name="direction" ariaLabel="Sales or purchases" defaultValue={query.direction ?? ""} options={[{ value: "", label: "Sales and purchases" }, ...(["sales", "purchases"] as const).map((direction) => ({ value: direction, label: taxDirectionLabels[direction] }))]} /></div>
        <div className="space-y-1"><Label htmlFor="emirate">Emirate</Label><Select key={query.emirate ?? ""} id="emirate" name="emirate" ariaLabel="Emirate" defaultValue={query.emirate ?? ""} options={[{ value: "", label: "All emirates" }, ...emirates.map((emirate) => ({ value: emirate, label: emirateLabels[emirate] })), { value: NO_EMIRATE, label: "No emirate" }]} /></div>
        <div className="space-y-1"><Label htmlFor="sourceType">Document type</Label><Select key={query.sourceType ?? ""} id="sourceType" name="sourceType" ariaLabel="Document type" defaultValue={query.sourceType ?? ""} options={VAT_SOURCE_OPTIONS} /></div>
        <div className="space-y-1 sm:col-span-2 lg:col-span-3"><Label htmlFor="party">Customer / supplier</Label><Input id="party" name="party" defaultValue={query.party ?? ""} /></div>
        <div className="flex items-end gap-2"><Button press={false} type="submit" className="flex-1"><Search className="size-4" /> Apply</Button><Button asChild type="button" variant="ghost"><Link href={`/b/${businessId}/reports/vat-transactions`}><X className="size-4" /> Clear</Link></Button></div>
      </div>
    </form>

    <ReportBody query={query}>
    <div className="data-panel">
      <div className="overflow-x-auto">
      <table className="data-table min-w-table-2xl">
        <thead><tr><th>Tax date</th><th>Document</th><th>Customer / supplier</th><th>Tax code</th><th>Category</th><th>Emirate</th><th className="text-right!">Net</th><th className="text-right!">VAT</th><th className="text-right!">Claimable</th></tr></thead>
        <tbody>{rows.length ? rows.map((row) => { const href = links.source(row.source_type, row.source_id); return <tr key={row.id}>
          <td>{formatDate(row.tax_date)}</td>
          <td className="font-medium">{href ? <Link className="text-primary hover:underline" href={href}>{row.supplier_number ?? row.source_number}</Link> : row.supplier_number ?? row.source_number}{row.supplier_number && <span className="block text-xs font-normal text-muted-foreground">{row.source_number}</span>}</td>
          <td>{row.party_name ?? "—"}</td>
          <td>{row.tax_code_name}</td>
          <td>{vatCategoryLabels[row.vat_category as VatCategory] ?? row.vat_category.replaceAll("_", " ")}</td>
          <td>{row.supply_emirate ? emirateLabels[row.supply_emirate as Emirate] : "—"}</td>
          <td className="money text-right">{formatMoney(row.net_amount_minor, access.business.currency)}</td>
          <td className="money text-right">{formatMoney(row.vat_amount_minor, access.business.currency)}</td>
          <td className="money text-right">{formatMoney(row.recoverable_vat_minor, access.business.currency)}</td>
        </tr>; }) : <tr><td colSpan={9} className="py-8 text-center text-muted-foreground">No VAT transactions match these filters.</td></tr>}</tbody>
        {totals.length > 0 && <tfoot>{totals.map((total) => <tr key={total.label} className="border-t border-border-strong bg-surface font-semibold">
          <td className="h-11 px-3" colSpan={6}>{total.label}</td>
          <td className="money h-11 px-3 text-right">{formatMoney(total.netMinor, access.business.currency)}</td>
          <td className="money h-11 px-3 text-right">{formatMoney(total.vatMinor, access.business.currency)}</td>
          <td className="money h-11 px-3 text-right">{formatMoney(total.recoverableMinor, access.business.currency)}</td>
        </tr>)}</tfoot>}
      </table>
      </div>
      {info.total > info.pageSize && (
        <ListPagination pathname={`/b/${businessId}/reports/vat-transactions`} searchParams={pageParams} info={info} defaultPageSize={REPORT_PAGE_SIZE} />
      )}
    </div>
    </ReportBody>
  </div>;
}
