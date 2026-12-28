import { Plus, Users } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import Link from "@/components/ui/link";
import { TabNav } from "@/components/ui/tab-indicator";
import { getBusinessTodayIso } from "@/core/format";
import { hasActionPermission } from "@/core/permissions/permissions";
import { requireModule } from "@/core/permissions/require-module";
import { EndOfServiceList } from "@/modules/payroll/components/end-of-service-list";
import { EndOfServiceSetAside } from "@/modules/payroll/components/end-of-service-set-aside";
import { isPeriod, shiftPeriod } from "@/modules/payroll/payroll-periods";
import { listEndOfService } from "@/modules/payroll/services/end-of-service-service";
import { getGratuityProvisionBalances, listGratuityAccruals, previewGratuityAccrual } from "@/modules/payroll/services/gratuity-accrual-service";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots, type ColumnVisibility } from "@/modules/preferences/snapshot-codec";

export const metadata = { title: "End of service" };

type TabProps = { businessId: string; userId: string; currency: string; columns: Record<string, ColumnVisibility> };

export default async function EndOfServicePage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ tab?: string; month?: string }> }) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "payroll");
  const page = `/b/${businessId}/payroll/end-of-service`;
  const tab = query.tab === "set-aside" ? "set-aside" : "employees";
  const shared: TabProps = { businessId, userId: user.id, currency: access.business.currency, columns: decodeColumnSnapshots(listPreferences(businessId, user.id)) };
  return (
    <div className="page-container">
      <PageHeader
        title="End of service"
        badges={(
          <InfoTip label="About end of service" side="bottom">
            Gratuity is the payment an employee gets on leaving after a year or more of work. Every month worked adds to what the business owes. Nothing is paid until somebody leaves.
          </InfoTip>
        )}
      />
      <TabNav className="mb-5" ariaLabel="End of service sections" active={tab} items={[{ key: "employees", label: "Employees", href: page }, { key: "set-aside", label: "Set aside", href: `${page}?tab=set-aside` }]} />
      {tab === "employees" ? <Employees {...shared} /> : <SetAside {...shared} month={query.month} />}
    </div>
  );
}

function Employees({ businessId, userId, currency, columns }: TabProps) {
  const rows = listEndOfService(businessId, userId);
  if (rows.length) return <EndOfServiceList businessId={businessId} currency={currency} rows={rows} serverSnapshot={columns["end-of-service"]} />;
  return (
    <EmptyState
      icon={<Users className="mx-auto mb-3 size-7 text-muted-foreground" />}
      title="No employees yet"
      action={<Button permission="create" asChild><Link href={`/b/${businessId}/payroll/employees/new`}><Plus className="size-4" /> New employee</Link></Button>}
    />
  );
}

function SetAside({ businessId, userId, currency, columns, month }: TabProps & { month?: string }) {
  // The last finished month: it is normally done after month end.
  const period = isPeriod(month) ? month : shiftPeriod(getBusinessTodayIso().slice(0, 7), -1);
  const { subledgerMinor, glMinor } = getGratuityProvisionBalances(businessId, userId);
  return (
    <EndOfServiceSetAside
      businessId={businessId}
      currency={currency}
      preview={previewGratuityAccrual(businessId, userId, period)}
      months={listGratuityAccruals(businessId, userId)}
      ledgerDifferenceMinor={glMinor - subledgerMinor}
      canOpenJournal={hasActionPermission(businessId, userId, "accounting", "view")}
      serverSnapshot={columns["gratuity-set-aside"]}
    />
  );
}
