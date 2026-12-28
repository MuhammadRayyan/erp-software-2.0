import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { DetailsTable } from "@/components/documents/document-details";
import { SettlementBanking } from "@/components/documents/document-details-sections";
import { AmendedBadge, PostingHistory } from "@/components/documents/posting-history";
import { NoticeToast } from "@/components/notice-toast";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import Link from "@/components/ui/link";
import { countLabel, formatDate, formatMoney } from "@/core/format";
import { hasActionPermission } from "@/core/permissions/permissions";
import { requireModule } from "@/core/permissions/require-module";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { getSourceBankingStatus } from "@/modules/banking/banking-report-service";
import { reachesApprovalLimit } from "@/modules/approvals/approval-constants";
import { approvalLimit } from "@/modules/approvals/approval-policy";
import { PayrollViewActions } from "@/modules/payroll/components/payroll-view-actions";
import { WpsFileButton } from "@/modules/payroll/components/wps-file-button";
import { PAY_METHOD_LABELS } from "@/modules/payroll/payroll-input";
import { periodLabel } from "@/modules/payroll/payroll-periods";
import { getSalaryPayment } from "@/modules/payroll/services/salary-payment-service";
import { PartyDetailsCard } from "@/modules/shared/party-page";

export const metadata = { title: "Salary payment" };

export default async function SalaryPaymentPage({ params, searchParams }: { params: Promise<{ businessId: string; paymentId: string }>; searchParams: Promise<{ notice?: string }> }) {
  const { businessId, paymentId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "payroll");
  const record = getSalaryPayment(businessId, user.id, paymentId);
  if (!record) notFound();
  const { payment, lines, amendmentJournals } = record;
  const base = `/b/${businessId}/payroll`;
  const money = (minor: number) => formatMoney(minor, access.business.currency);
  const canViewAccounting = hasActionPermission(businessId, user.id, "accounting", "view");
  const [files] = attachmentsTab(businessId, user.id, access, "salary_payment", paymentId);

  return (
    <div className="page-container">
      <NoticeToast message={query.notice} />
      <Breadcrumbs businessId={businessId} items={[{ label: "Salary payments", href: `${base}/payments` }, { label: payment.paymentNumber }]} />
      <PageHeader
        stacked
        title={payment.paymentNumber}
        titleClassName="tabular"
        badges={<><StatusBadge status={payment.status} /><AmendedBadge journals={amendmentJournals} /></>}
        meta={
          <>
            <p className="mt-1 text-sm text-muted-foreground">{formatDate(payment.date)}</p>
            <p className="money mt-3 text-xl font-semibold">{money(payment.totalMinor)}</p>
          </>
        }
      >
        <PayrollViewActions businessId={businessId} kind="payment" id={paymentId} number={payment.paymentNumber} status={payment.status} needsApproval={reachesApprovalLimit(approvalLimit(businessId, user.id, "supplier_payment"), payment.totalMinor)}>
          {payment.status !== "void" && lines.some((line) => line.payMethod === "wps") && <WpsFileButton businessId={businessId} paymentId={paymentId} />}
        </PayrollViewActions>
      </PageHeader>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          <section aria-label="Employees" className="rounded-lg border border-border bg-surface-raised p-5">
            <h2 className="text-base font-semibold">{countLabel(lines.length, "payslip")}</h2>
            <div className="mt-4">
              <DetailsTable>
                <thead><tr><th>Employee</th><th>Month</th><th>Payslip</th><th>Paid by</th><th className="text-right!">Net pay</th><th className="text-right!">Paid here</th></tr></thead>
                <tbody>
                  {lines.map((line) => (
                    <tr key={line.id}>
                      <td><Link href={`${base}/employees/${line.employeeId}`} className="font-medium text-primary hover:underline">{line.employeeName}</Link></td>
                      <td>{periodLabel(line.period)}</td>
                      <td><Link href={`${base}/payslips/${line.payslipId}`} className="tabular text-primary hover:underline">{line.payslipNumber}</Link></td>
                      <td className="text-muted-foreground">{PAY_METHOD_LABELS[line.payMethod]}</td>
                      <td className="money text-right">{money(line.netMinor)}</td>
                      <td className="money text-right font-medium">{money(line.amountMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </DetailsTable>
            </div>
          </section>
          {files?.content}
        </div>
        <div className="space-y-5">
          <PartyDetailsCard title="Details" details={[
            { label: "Paid from", value: payment.bankAccountName },
            { label: "Reference", value: payment.reference },
            ...(payment.notes ? [{ label: "Notes", value: payment.notes, wide: true }] : []),
          ]} />
          <SettlementBanking businessId={businessId} status={payment.status} banking={getSourceBankingStatus(businessId, user.id, "salary_payment", paymentId)} canOpenBankAccount={hasActionPermission(businessId, user.id, "banking", "view")} />
          {payment.status !== "draft" && canViewAccounting && <DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "salary_payment", id: paymentId }]} />}
          <PostingHistory businessId={businessId} journals={amendmentJournals} linkJournals={canViewAccounting} />
        </div>
      </div>
    </div>
  );
}
