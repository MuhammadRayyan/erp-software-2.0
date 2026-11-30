import Link from "next/link";
import { FileCode2, Settings } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatMoney } from "@/core/format";
import { hasActionPermission } from "@/core/permissions/permissions";
import { requireModule } from "@/core/permissions/require-module";
import { getEInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { listEInvoiceRegister, type RegisterFilter } from "@/modules/einvoicing/einvoice-service";
import { EInvoiceStatusBadge } from "@/modules/einvoicing/ui/status";
import { RegisterBulkActions } from "@/modules/einvoicing/ui/register-actions";

export const metadata = { title: "E-Invoicing" };

const FILTERS: { value: RegisterFilter; label: string; countKey?: string }[] = [
  { value: "open", label: "Open" },
  { value: "overdue", label: "Overdue", countKey: "overdue" },
  { value: "NeedsData", label: "Needs data", countKey: "NeedsData" },
  { value: "Ready", label: "Ready", countKey: "Ready" },
  { value: "Queued", label: "Queued", countKey: "Queued" },
  { value: "Submitted", label: "Submitted", countKey: "Submitted" },
  { value: "Rejected", label: "Rejected", countKey: "Rejected" },
  { value: "Failed", label: "Failed", countKey: "Failed" },
  { value: "Held", label: "Held", countKey: "Held" },
  { value: "Accepted", label: "Accepted", countKey: "Accepted" },
  { value: "NotApplicable", label: "Not applicable", countKey: "NotApplicable" },
  { value: "all", label: "All" },
];

export default async function EInvoiceRegisterPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ status?: string; q?: string }>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "einvoicing");
  const sp = await searchParams;
  const filter = (FILTERS.find((entry) => entry.value === sp.status)?.value ?? "open") as RegisterFilter;
  const search = (sp.q ?? "").slice(0, 80);
  const { rows, counts } = listEInvoiceRegister(businessId, user.id, filter, search);
  const settings = getEInvoiceSettings(businessId, user.id);
  const active = settings.enabled && settings.aspEnvironment !== "disabled";
  const canSubmit = hasActionPermission(businessId, user.id, "einvoicing", "submit");
  const href = (status: RegisterFilter) => `/b/${businessId}/einvoicing?status=${status}${search ? `&q=${encodeURIComponent(search)}` : ""}`;
  const docHref = (row: (typeof rows)[number]) => row.sourceType === "sales_invoice" ? `/b/${businessId}/sales/invoices/${row.sourceId}` : `/b/${businessId}/sales/credit-notes/${row.sourceId}`;

  return (
    <div className="page-container">
      <PageHeader title="E-Invoicing" description="Every posted sales invoice and credit note with its e-invoice status and reporting deadline (14 business days).">
        <RegisterBulkActions businessId={businessId} canSubmit={canSubmit && active} readyCount={counts.Ready ?? 0} needsDataCount={counts.NeedsData ?? 0} />
        <Link href={`/b/${businessId}/settings/einvoicing`} className="inline-flex h-9 items-center gap-1.5 rounded-[6px] border border-border-strong bg-surface-raised px-3 text-sm font-medium hover:bg-surface-muted">
          <Settings className="size-4" /> Settings
        </Link>
      </PageHeader>
      {!active && (
        <div className="mb-4 rounded-md border border-info/25 bg-info/10 px-3 py-2 text-sm">
          E-invoicing is off. <Link className="font-medium text-primary hover:underline" href={`/b/${businessId}/settings/einvoicing`}>Enable it in settings</Link> to create e-invoices when documents are posted.
        </div>
      )}
      {active && settings.aspEnvironment === "mock" && (
        <div className="mb-4 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm">Mock provider: submissions are simulated and nothing is sent to the FTA.</div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        {FILTERS.map((entry) => {
          const count = entry.countKey ? counts[entry.countKey] ?? 0 : null;
          const selected = entry.value === filter;
          return (
            <Link key={entry.value} href={href(entry.value)} aria-current={selected ? "page" : undefined}
              className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface hover:bg-surface-muted"}`}>
              {entry.label}{count ? <span className={selected ? "" : entry.value === "overdue" || entry.value === "Failed" || entry.value === "Rejected" ? "text-danger" : "text-muted-foreground"}>{count}</span> : null}
            </Link>
          );
        })}
        <form className="ml-auto" action={`/b/${businessId}/einvoicing`}>
          <input type="hidden" name="status" value={filter} />
          <input name="q" defaultValue={search} placeholder="Search number or customer" className="h-8 w-56 rounded-md border border-border bg-surface px-2.5 text-sm" aria-label="Search e-invoices" />
        </form>
      </div>
      {rows.length ? (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface-raised">
          <table className="data-table min-w-table-xl">
            <thead>
              <tr><th>Document</th><th>Date</th><th>Customer</th><th className="text-right!">Total</th><th>Status</th><th>Report by</th><th>Issue</th></tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <Link href={docHref(row)} className="tabular font-medium text-primary hover:underline">{row.number}</Link>
                    <span className="block text-xs text-muted-foreground">{row.sourceType === "sales_invoice" ? "Invoice" : "Credit note"}</span>
                  </td>
                  <td>{formatDate(row.documentDate)}</td>
                  <td>{row.customerName}</td>
                  <td className="money text-right">{formatMoney(row.totalMinor, row.currencyCode)}</td>
                  <td><div className="flex flex-wrap items-center gap-1"><EInvoiceStatusBadge status={row.status} />{row.environment === "mock" && row.status !== "NotApplicable" && <Badge tone="neutral">mock</Badge>}</div></td>
                  <td>{row.reportDueDate ? <span className={row.overdue ? "font-semibold text-danger" : ""}>{formatDate(row.reportDueDate)}{row.overdue ? " · overdue" : ""}</span> : "—"}</td>
                  <td className="max-w-md text-sm text-muted-foreground">{row.issue ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length >= 500 && <p className="px-3 py-2 text-xs text-muted-foreground">Showing the first 500. Narrow the filter or search.</p>}
        </div>
      ) : (
        <EmptyState
          icon={<FileCode2 className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title={filter === "open" ? "Nothing waiting" : "No e-invoices in this view"}
          description={active ? "Posted sales invoices and credit notes appear here with their e-invoice status." : "Enable e-invoicing to start creating e-invoices."}
        />
      )}
    </div>
  );
}
