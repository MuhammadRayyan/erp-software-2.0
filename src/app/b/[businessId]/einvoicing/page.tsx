import Link from "@/components/ui/link";
import { FileCode2, Settings } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { hasActionPermission } from "@/core/permissions/permissions";
import { requireModule } from "@/core/permissions/require-module";
import { getEInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { listEInvoiceRegister, type RegisterFilter } from "@/modules/einvoicing/einvoice-service";
import { EInvoiceListCell, deadlinePhrase } from "@/modules/einvoicing/ui/status";
import { RegisterBulkActions } from "@/modules/einvoicing/ui/register-actions";
import { Callout } from "@/components/ui/callout";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "E-Invoicing" };

// Grouped by what the user does next; the single-status filters still work from links (?status=Accepted).
const FILTERS: { value: RegisterFilter; label: string; urgent?: boolean }[] = [
  { value: "open", label: "Open" },
  { value: "attention", label: "Needs attention", urgent: true },
  { value: "Ready", label: "Ready to send" },
  { value: "in_progress", label: "In progress" },
  { value: "Accepted", label: "Accepted" },
  { value: "NotApplicable", label: "Not applicable" },
  { value: "all", label: "All" },
];
const ALL_FILTERS: RegisterFilter[] = ["open", "attention", "in_progress", "all", "NeedsData", "Ready", "Queued", "Submitted", "Accepted", "Rejected", "Failed", "Held", "NotApplicable", "overdue"];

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
  const filter = ALL_FILTERS.find((value) => value === sp.status) ?? "open";
  const search = (sp.q ?? "").slice(0, 80);
  const { rows, counts } = listEInvoiceRegister(businessId, user.id, filter, search);
  const settings = getEInvoiceSettings(businessId, user.id);
  const active = settings.enabled && settings.aspEnvironment !== "disabled";
  const today = getBusinessTodayIso();
  const canSubmit = hasActionPermission(businessId, user.id, "einvoicing", "submit");
  const href = (status: RegisterFilter) => `/b/${businessId}/einvoicing?status=${status}${search ? `&q=${encodeURIComponent(search)}` : ""}`;
  const docHref = (row: (typeof rows)[number]) => row.sourceType === "sales_invoice" ? `/b/${businessId}/sales/invoices/${row.sourceId}` : `/b/${businessId}/sales/credit-notes/${row.sourceId}`;

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="E-Invoicing" description="Every posted sales invoice and credit note with its e-invoice status and reporting deadline (14 business days).">
        <RegisterBulkActions businessId={businessId} canSubmit={canSubmit && active} readyCount={counts.Ready ?? 0} needsDataCount={counts.NeedsData ?? 0} />
        <Button asChild variant="secondary">
          <Link href={`/b/${businessId}/settings/einvoicing`}><Settings className="size-4" /> Settings</Link>
        </Button>
      </PageHeader>
      {!active && (
        <Callout tone="info" className="mb-4">
          E-invoicing is off. <Link className="font-medium text-primary hover:underline" href={`/b/${businessId}/settings/einvoicing`}>Enable it in settings</Link> to create e-invoices when documents are posted.
        </Callout>
      )}
      {active && settings.aspEnvironment === "mock" && (
        <Callout tone="warning" className="mb-4"><strong className="font-medium">Test mode.</strong> E-invoices go to a mock provider: sending is simulated and nothing reaches the FTA.</Callout>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        {FILTERS.map((entry) => {
          const count = counts[entry.value] ?? 0;
          const selected = entry.value === filter;
          return (
            <Link key={entry.value} href={href(entry.value)} aria-current={selected ? "page" : undefined}
              className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface hover:bg-surface-muted"}`}>
              {entry.label}{count ? <span className={selected ? "text-primary-foreground/85" : entry.urgent ? "font-semibold text-danger" : "text-muted-foreground"}>{count}</span> : null}
            </Link>
          );
        })}
        <form className="ml-auto" action={`/b/${businessId}/einvoicing`}>
          <input type="hidden" name="status" value={filter} />
          <Input name="q" defaultValue={search} placeholder="Search number or customer" className="h-8 w-56" aria-label="Search e-invoices" />
        </form>
      </div>
      {rows.length ? (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface-raised">
          <table className="data-table min-w-table-xl">
            <thead>
              <tr><th>Document</th><th>Date</th><th>Customer</th><th className="text-right!">Total</th><th>E-invoice</th><th>Report by</th><th>Details</th></tr>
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
                  <td><EInvoiceListCell status={row.status} documentHref={docHref(row)} /></td>
                  <td>{row.reportDueDate && row.status !== "Accepted" && row.status !== "NotApplicable" ? <span className={row.overdue ? "font-semibold text-danger" : ""}>{formatDate(row.reportDueDate)}<span className="block text-xs font-normal text-muted-foreground">{deadlinePhrase(row.reportDueDate, today)}</span></span> : <span className="text-muted-foreground">—</span>}</td>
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
          title={filter === "open" || filter === "attention" ? "All caught up" : "No e-invoices in this view"}
          description={active ? "Posted sales invoices and credit notes appear here with their e-invoice status." : "Enable e-invoicing to start creating e-invoices."}
        />
      )}
    </div>
  );
}
