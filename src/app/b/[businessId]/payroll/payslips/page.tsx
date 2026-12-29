import { Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { LiveRefresh } from "@/components/live-refresh";
import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { getBaseCurrency } from "@/modules/currency/currency";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { PayslipMonth } from "@/modules/payroll/components/payslip-month";
import { PayslipTable } from "@/modules/payroll/components/payslip-table";
import { PayslipsHeader } from "@/modules/payroll/components/payslips-header";
import { isPeriod } from "@/modules/payroll/payroll-periods";
import { hasGratuitySetAside } from "@/modules/payroll/services/gratuity-accrual-service";
import { listPayrollBankAccounts } from "@/modules/payroll/services/payroll-accounts";
import { getPayrollMonth, workingPeriod } from "@/modules/payroll/services/payroll-month-service";
import { approvalLimit } from "@/modules/approvals/approval-policy";
import { usualAccounts } from "@/modules/payroll/services/salary-payment-service";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = { title: "Payslips" };

export default async function PayslipsPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  /** `month`: one month ("2026-12"), or "all" for the plain list of payslips. */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "payroll");
  const { month } = await searchParams;
  const base = `/b/${businessId}/payroll`;
  const snapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  if (month === "all") {
    const list = listDocuments("payslip", businessId, user.id, await loadDocumentListParams(searchParams));
    const add = <Button asChild permission="create"><Link href={`${base}/payslips/new`}><Plus className="size-4" /> New payslip</Link></Button>;
    return (
      <div className="page-container">
        <LiveRefresh />
        <PayslipsHeader businessId={businessId}>{add}</PayslipsHeader>
        {list.unfilteredTotal
          ? <PayslipTable businessId={businessId} currency={access.business.currency} list={list} serverSnapshot={snapshots["payroll-payslips"]} />
          : <EmptyState page="/payroll/payslips" title="No payslips yet" action={add} />}
      </div>
    );
  }

  const { sqlite } = getBusinessDb(businessId, user.id);
  const today = getBusinessTodayIso();
  const period = typeof month === "string" && isPeriod(month) ? month : workingPeriod(businessId, user.id, today);
  const data = getPayrollMonth(businessId, user.id, period);
  const currency = getBaseCurrency(sqlite);
  const accounts = listPayrollBankAccounts(sqlite);
  return (
    <div className="page-container">
      <LiveRefresh />
      {/* What is ticked and open belongs to one month. */}
      <PayslipMonth
        key={period} businessId={businessId} month={data} currency={currency.code} minorUnit={currency.minor_unit} today={today}
        bankAccounts={accounts.map((account) => ({ value: account.id, label: account.name, isCash: account.isCash }))} usualAccounts={usualAccounts(sqlite, accounts)}
        approvalLimit={approvalLimit(businessId, user.id, "supplier_payment")}
        setsGratuityAside={hasGratuitySetAside(sqlite)} serverSnapshot={snapshots["payroll-month"]}
      />
    </div>
  );
}
