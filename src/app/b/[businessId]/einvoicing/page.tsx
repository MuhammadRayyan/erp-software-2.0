import Link from "@/components/ui/link";
import { FileCode2, Settings } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getBusinessTodayIso } from "@/core/format";
import { hasActionPermission } from "@/core/permissions/permissions";
import { requireModule } from "@/core/permissions/require-module";
import { getEInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { listEInvoiceRegister, type RegisterFilter } from "@/modules/einvoicing/einvoice-service";
import { EInvoiceRegisterTable } from "@/modules/einvoicing/ui/einvoice-register-table";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { RegisterBulkActions } from "@/modules/einvoicing/ui/register-actions";
import { Callout } from "@/components/ui/callout";
import { TabNav } from "@/components/ui/tab-indicator";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "E-invoicing" };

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
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="E-invoicing">
        <RegisterBulkActions businessId={businessId} canSubmit={canSubmit && active} readyCount={counts.sendable ?? 0} needsDataCount={counts.NeedsData ?? 0} />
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
      <EInvoiceRegisterTable
        businessId={businessId}
        rows={rows}
        today={today}
        serverSnapshot={columnSnapshots["einvoice-register"]}
        toolbar={
          <>
            <TabNav
              ariaLabel="E-invoice status"
              className="border-b-0"
              innerClassName="gap-5"
              active={filter}
              items={FILTERS.map((entry) => {
                const count = counts[entry.value] ?? 0;
                return {
                  key: entry.value,
                  href: href(entry.value),
                  label: (
                    <>
                      {entry.label}
                      {count ? <span className={entry.urgent ? "font-semibold text-danger" : "text-muted-foreground"}>{count}</span> : null}
                    </>
                  ),
                };
              })}
            />
            <form className="ml-auto pb-2" action={`/b/${businessId}/einvoicing`}>
              <input type="hidden" name="status" value={filter} />
              <Input name="q" defaultValue={search} placeholder="Search number or customer" className="h-8 w-56" aria-label="Search e-invoices" />
            </form>
          </>
        }
      />
      {rows.length ? null : (
        <EmptyState
          icon={<FileCode2 className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title={filter === "open" || filter === "attention" ? "All caught up" : "No e-invoices in this view"}
          description={active ? "Posted sales invoices and credit notes appear here with their e-invoice status." : "Enable e-invoicing to start creating e-invoices."}
        />
      )}
    </div>
  );
}
