import { Plus, HandCoins } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { LiveRefresh } from "@/components/live-refresh";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import Link from "@/components/ui/link";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { AdvanceList } from "@/modules/payroll/components/payroll-money-lists";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = { title: "Advances" };

export default async function AdvancesPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "payroll");
  const list = listDocuments("employee-advance", businessId, user.id, await loadDocumentListParams(searchParams));
  const add = <Button asChild permission="create"><Link href={`/b/${businessId}/payroll/advances/new`}><Plus className="size-4" /> Give advance</Link></Button>;
  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="Advances" badges={
        <InfoTip label="How advances work">Money given to an employee ahead of the salary is not a cost: they owe it to you, so it is kept under Employee Advances. Each payslip deducts what was agreed until nothing is left. By itself the app never deducts more than half of the pay, the most the Labour Law allows.</InfoTip>
      }>{add}</PageHeader>
      {list.unfilteredTotal ? (
        <AdvanceList businessId={businessId} currency={access.business.currency} list={list} serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["payroll-advances"]} />
      ) : (
        <EmptyState icon={<HandCoins className="mx-auto mb-3 size-7 text-muted-foreground" />} title="No advances yet" action={add} />
      )}
    </div>
  );
}
