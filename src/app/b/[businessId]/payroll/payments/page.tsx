import { Plus, Banknote } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { LiveRefresh } from "@/components/live-refresh";
import { NoticeToast } from "@/components/notice-toast";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import Link from "@/components/ui/link";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { SalaryPaymentList } from "@/modules/payroll/components/payroll-money-lists";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = { title: "Salary payments" };

export default async function SalaryPaymentsPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "payroll");
  const { notice } = await searchParams;
  const list = listDocuments("salary-payment", businessId, user.id, await loadDocumentListParams(searchParams));
  const add = <Button asChild permission="create"><Link href={`/b/${businessId}/payroll/payments/new`}><Plus className="size-4" /> New salary payment</Link></Button>;
  return (
    <div className="page-container">
      <LiveRefresh />
      <NoticeToast message={typeof notice === "string" ? notice : undefined} />
      <PageHeader title="Salary payments" badges={
        <InfoTip label="How salary payments work">A payment takes the salaries off Payroll Payable, what you owe your staff, and out of the bank or cash account you choose. The cost was booked by the payslips already. One payment can hold many employees, and the WPS file for the bank is made from it.</InfoTip>
      }>{add}</PageHeader>
      {list.unfilteredTotal ? (
        <SalaryPaymentList businessId={businessId} currency={access.business.currency} list={list} serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["payroll-payments"]} />
      ) : (
        <EmptyState icon={<Banknote className="mx-auto mb-3 size-7 text-muted-foreground" />} title="No salary payments yet" action={add} />
      )}
    </div>
  );
}
