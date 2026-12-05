import { BackLink } from "@/components/back-link";
import Link from "@/components/ui/link";
import { Download, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { requireModule } from "@/core/permissions/require-module";
import { formatMoney } from "@/core/format";
import {
  emirateLabels,
  emirates,
  taxDirectionLabels,
  vatCategories,
  vatCategoryLabels,
  type Emirate,
  type VatCategory,
} from "@/modules/tax/uae-vat-config";
import { getVatDetailFilterOptions, getVatTransactionDetail } from "@/modules/tax/vat-report-service";
import { listSavedReports } from "@/modules/reports/saved-report-service";
import { SavedReportToolbar } from "@/components/reports/saved-report-toolbar";
import { journalSourceHref } from "@/modules/accounting/journal-source";
import { Select } from "@/components/ui/select";

const VAT_SOURCE_OPTIONS = [
  { value: "", label: "All sources" },
  { value: "sales_invoice", label: "Sales Invoice" },
  { value: "sales_credit_note", label: "Sales Credit Note" },
  { value: "purchase_invoice", label: "Purchase Invoice" },
  { value: "bank_transaction", label: "Bank Transaction" },
];

function sourceHref(businessId: string, type: string, id: string) {
  return journalSourceHref(businessId, type, id) ?? "#";
}

export default async function VatTransactionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "reports");
  const rows = getVatTransactionDetail(businessId, user.id, query);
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
    <div className="page-header flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="page-title">VAT Transaction Detail</h1>
        <p className="page-description">Posted source tax detail with preserved classifications and drill-down totals.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SavedReportToolbar
          businessId={businessId}
          reportType="vat_transactions"
          currentConfig={query}
          savedViews={savedViews}
          activeViewId={query.viewId}
          basePath={`/b/${businessId}/reports/vat-transactions`}
        />
        <Button permission={"export"} asChild variant="secondary" size="sm">
          <a href={`/api/businesses/${businessId}/tax/vat/export?type=detail&${detailQuery}`}>
            <Download className="size-4" /> Export CSV
          </a>
        </Button>
      </div>
    </div>

    <form method="get" className="mb-5 rounded-lg border border-border bg-surface-raised p-4">
      {query.bucket && <input type="hidden" name="bucket" value={query.bucket} />}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1"><Label htmlFor="periodId">VAT period</Label><Select searchable key={query.periodId ?? ""} id="periodId" name="periodId" ariaLabel="VAT period" defaultValue={query.periodId ?? ""} options={[{ value: "", label: "Custom / all dates" }, ...options.periods.map((period) => ({ value: period.id, label: period.period_reference }))]} /></div>
        <div className="space-y-1"><Label htmlFor="dateFrom">Tax date from</Label><Input id="dateFrom" name="dateFrom" type="date" defaultValue={query.dateFrom ?? ""} /></div>
        <div className="space-y-1"><Label htmlFor="dateTo">Tax date to</Label><Input id="dateTo" name="dateTo" type="date" defaultValue={query.dateTo ?? ""} /></div>
        <div className="space-y-1"><Label htmlFor="taxCodeId">Tax code</Label><Select searchable key={query.taxCodeId ?? ""} id="taxCodeId" name="taxCodeId" ariaLabel="Tax code" defaultValue={query.taxCodeId ?? ""} options={[{ value: "", label: "All tax codes" }, ...options.taxCodes.map((code) => ({ value: code.id, label: code.name }))]} /></div>
        <div className="space-y-1"><Label htmlFor="category">Category</Label><Select key={query.category ?? ""} id="category" name="category" ariaLabel="Category" defaultValue={query.category ?? ""} options={[{ value: "", label: "All categories" }, ...vatCategories.map((category) => ({ value: category, label: vatCategoryLabels[category] }))]} /></div>
        <div className="space-y-1"><Label htmlFor="direction">Direction</Label><Select key={query.direction ?? ""} id="direction" name="direction" ariaLabel="Direction" defaultValue={query.direction ?? ""} options={[{ value: "", label: "Sales and Purchases" }, ...(["sales", "purchases"] as const).map((direction) => ({ value: direction, label: taxDirectionLabels[direction] }))]} /></div>
        <div className="space-y-1"><Label htmlFor="emirate">Supply Emirate</Label><Select key={query.emirate ?? ""} id="emirate" name="emirate" ariaLabel="Supply Emirate" defaultValue={query.emirate ?? ""} options={[{ value: "", label: "All Emirates" }, ...emirates.map((emirate) => ({ value: emirate, label: emirateLabels[emirate] }))]} /></div>
        <div className="space-y-1"><Label htmlFor="sourceType">Source type</Label><Select key={query.sourceType ?? ""} id="sourceType" name="sourceType" ariaLabel="Source type" defaultValue={query.sourceType ?? ""} options={VAT_SOURCE_OPTIONS} /></div>
        <div className="space-y-1 sm:col-span-2 lg:col-span-3"><Label htmlFor="party">Customer / Supplier</Label><Input id="party" name="party" defaultValue={query.party ?? ""} placeholder="Search party name" /></div>
        <div className="flex items-end gap-2"><Button press={false} type="submit" className="flex-1"><Search className="size-4" /> Apply filters</Button><Button asChild type="button" variant="ghost"><Link href={`/b/${businessId}/reports/vat-transactions`}><X className="size-4" /> Clear</Link></Button></div>
      </div>
    </form>

    <div className="data-panel overflow-x-auto">
      <table className="data-table min-w-table-2xl">
        <thead><tr><th>Tax date</th><th>Document</th><th>Party</th><th>Tax code</th><th>Category</th><th>Emirate</th><th className="text-right!">Net</th><th className="text-right!">VAT</th><th className="text-right!">Recoverable</th></tr></thead>
        <tbody>{rows.length ? rows.map((row) => <tr key={row.id}>
          <td>{row.tax_date}</td>
          <td className="font-medium"><Link className="text-primary hover:underline" href={sourceHref(businessId, row.source_type, row.source_id)}>{row.source_number}</Link></td>
          <td>{row.party_name ?? "—"}</td>
          <td>{row.tax_code_name}</td>
          <td>{vatCategoryLabels[row.vat_category as VatCategory] ?? row.vat_category.replaceAll("_", " ")}</td>
          <td>{row.supply_emirate ? emirateLabels[row.supply_emirate as Emirate] : "—"}</td>
          <td className="money text-right">{formatMoney(row.net_amount_minor, access.business.currency)}</td>
          <td className="money text-right">{formatMoney(row.vat_amount_minor, access.business.currency)}</td>
          <td className="money text-right">{formatMoney(row.recoverable_vat_minor, access.business.currency)}</td>
        </tr>) : <tr><td colSpan={9} className="py-8 text-center text-muted-foreground">No posted tax-detail rows match these filters.</td></tr>}</tbody>
      </table>
    </div>
  </div>;
}
