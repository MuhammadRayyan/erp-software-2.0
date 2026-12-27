import { CalendarCheck, Plus, ReceiptText } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { LiveRefresh } from "@/components/live-refresh";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { PayslipTable } from "@/modules/payroll/components/payslip-table";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = { title: "Payslips" };

export default async function PayslipsPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "payroll");
  const list = listDocuments("payslip", businessId, user.id, await loadDocumentListParams(searchParams));
  const base = `/b/${businessId}/payroll`;
  const payRun = <Button asChild permission="create"><Link href={`${base}/run`}><CalendarCheck className="size-4" /> Pay run</Link></Button>;
  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="Payslips">
        <Button asChild permission="create" variant="secondary"><Link href={`${base}/payslips/new`}><Plus className="size-4" /> New payslip</Link></Button>
        {payRun}
      </PageHeader>
      {list.unfilteredTotal ? (
        <PayslipTable businessId={businessId} currency={access.business.currency} list={list} serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["payroll-payslips"]} />
      ) : (
        <EmptyState icon={<ReceiptText className="mx-auto mb-3 size-7 text-muted-foreground" />} title="No payslips yet" action={payRun} />
      )}
    </div>
  );
}
