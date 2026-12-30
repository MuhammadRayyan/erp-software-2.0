import Link from "@/components/ui/link";
import { Settings } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { ListPagination } from "@/components/list-pagination";
import { LiveRefresh } from "@/components/live-refresh";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { getBusinessTodayIso } from "@/core/format";
import { hasActionPermission } from "@/core/permissions/permissions";
import { requireModule } from "@/core/permissions/require-module";
import { buildPreservedSearchParams, loadEInvoiceListParams, sanitizePage, sanitizePageSize } from "@/lib/list-query-params";
import { DATE_PATTERN } from "@/lib/params";
import { listEInvoiceRegister, listEInvoiceRegisterCustomers, type RegisterFilter } from "@/modules/einvoicing/einvoice-service";
import { eInvoicingActive, getEInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { isPractice } from "@/modules/einvoicing/domain/status";
import { EInvoiceRegisterTable } from "@/modules/einvoicing/ui/einvoice-register-table";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = { title: "E-invoicing" };

export default async function EInvoiceRegisterPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "einvoicing");
  const sp = await loadEInvoiceListParams(searchParams);
  const query = {
    q: sp.q.slice(0, 80) || undefined,
    status: (sp.status || undefined) as RegisterFilter | undefined,
    customerId: sp.customerId || undefined,
    from: DATE_PATTERN.test(sp.from) ? sp.from : undefined,
    to: DATE_PATTERN.test(sp.to) ? sp.to : undefined,
    sort: sp.sort || undefined,
    dir: sp.dir,
  };
  const { rows, counts, ...pagination } = listEInvoiceRegister(businessId, user.id, { ...query, page: sanitizePage(sp.page), pageSize: sanitizePageSize(sp.pageSize) });
  const settings = getEInvoiceSettings(businessId, user.id);
  const active = eInvoicingActive(settings);
  const canSubmit = active && hasActionPermission(businessId, user.id, "einvoicing", "submit");
  const canConfigure = hasActionPermission(businessId, user.id, "einvoicing", "configure");
  const allCount = counts.all ?? 0;

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="E-invoicing">
        <Button asChild variant="secondary">
          <Link href={`/b/${businessId}/settings/einvoicing`}><Settings className="size-4" /> Settings</Link>
        </Button>
      </PageHeader>
      {!active && (
        <Callout tone="info" className="mb-4">
          E-invoicing is off. {canConfigure ? <Link className="font-medium text-primary hover:underline" href={`/b/${businessId}/settings/einvoicing`}>Set it up</Link> : "An administrator sets this up."}
        </Callout>
      )}
      {active && settings.aspEnvironment === "mock" && (
        <Callout tone="warning" className="mb-4"><strong className="font-medium">Practice mode.</strong> Nothing reaches your customers or the FTA.</Callout>
      )}
      {allCount === 0 ? (
        <EmptyState page="/einvoicing" title="No e-invoices yet" />
      ) : (
        <EInvoiceRegisterTable
          businessId={businessId}
          rows={rows}
          total={pagination.total}
          counts={counts}
          customers={listEInvoiceRegisterCustomers(businessId, user.id)}
          today={getBusinessTodayIso()}
          canSubmit={canSubmit}
          practice={active && isPractice(settings.aspEnvironment)}
          serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["einvoice-register"]}
          footer={
            <ListPagination
              pathname={`/b/${businessId}/einvoicing`}
              searchParams={buildPreservedSearchParams({ ...query, dir: query.sort ? query.dir : undefined, pageSize: pagination.pageSize })}
              info={pagination}
            />
          }
        />
      )}
    </div>
  );
}
