import { advanceName } from "@/modules/documents/record-names";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { DetailsTable } from "@/components/documents/document-details";
import { AmendedBadge } from "@/components/documents/posting-history";
import { DocumentHistory } from "@/modules/history/components/document-history";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import Link from "@/components/ui/link";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { hasActionPermission } from "@/core/permissions/permissions";
import { requireModule } from "@/core/permissions/require-module";
import { cn } from "@/lib/cn";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { getClosedUpTo } from "@/modules/accounting/services/financial-lock-service";
import { getSourceBankingStatus } from "@/modules/banking/banking-report-service";
import { getBankMatch } from "@/modules/banking/matching-service";
import { voidMatchText } from "@/modules/banking/words";
import { getBaseCurrency } from "@/modules/currency/currency";
import { RecordRepaymentButton, VoidRepaymentButton } from "@/modules/payroll/components/advance-repayment";
import { reachesApprovalLimit } from "@/modules/approvals/approval-constants";
import { approvalLimit } from "@/modules/approvals/approval-policy";
import { paidFromDetails } from "@/modules/payroll/components/paid-from-details";
import { PayrollViewActions } from "@/modules/payroll/components/payroll-view-actions";
import { periodLabel } from "@/modules/payroll/payroll-periods";
import { getAdvance } from "@/modules/payroll/services/advance-service";
import { listPayrollBankAccounts, startAccount } from "@/modules/payroll/services/payroll-accounts";
import { PartyDetailsCard } from "@/modules/shared/party-page";

export default async function AdvancePage({ params }: { params: Promise<{ businessId: string; advanceId: string }> }) {
  const { businessId, advanceId } = await params;
  const { user, access } = await requireModule(businessId, "payroll");
  const record = getAdvance(businessId, user.id, advanceId);
  if (!record) notFound();
  const { advance, history, edits, voidHold } = record;
  const { sqlite } = getBusinessDb(businessId, user.id);
  const currency = getBaseCurrency(sqlite);
  const accounts = listPayrollBankAccounts(sqlite);
  const money = (minor: number) => formatMoney(minor, currency.code, currency.minor_unit);
  const base = `/b/${businessId}/payroll`;
  const canViewAccounting = hasActionPermission(businessId, user.id, "accounting", "view");
  const [files] = attachmentsTab(businessId, user.id, access, "employee_advance", advanceId);
  const repayments = history.filter((event) => event.kind === "repayment");
  const posted = advance.status === "posted";
  const recovered = advance.deductedMinor + advance.repaidMinor;
  const repaidPercent = Math.floor((recovered / advance.amountMinor) * 100);
  const status = posted ? (advance.balanceMinor > 0 ? "open" : "settled") : advance.status;

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Advances", href: `${base}/advances` }, { label: advanceName(advance.employeeName) }]} />
      <PageHeader
        stacked
        title={<>{advanceName("")}<Link href={`${base}/employees/${advance.employeeId}?tab=advances`} className="hover:text-primary hover:underline">{advance.employeeName}</Link></>}
        badges={<><StatusBadge status={status} /><AmendedBadge times={edits} /></>}
        meta={
          <>
            <p className="mt-1 text-sm text-muted-foreground">{formatDate(advance.date)} · <span className="tabular">{advance.advanceNumber}</span></p>
          </>
        }
      >
        <PayrollViewActions voidNote={voidMatchText(getBankMatch(businessId, user.id, "employee_advance", advanceId))} businessId={businessId} kind="advance" id={advanceId} number={advance.advanceNumber} status={advance.status} voidHold={voidHold} needsApproval={advance.bankAccountId !== null && reachesApprovalLimit(approvalLimit(businessId, user.id, "supplier_payment"), advance.amountMinor)} pdfHref={`/api/businesses/${businessId}/documents/employee-advance/${advanceId}/pdf`}>
          {advance.balanceMinor > 0 && (
            <RecordRepaymentButton approvalLimit={approvalLimit(businessId, user.id, "receipt")} businessId={businessId} advanceId={advanceId} balanceMinor={advance.balanceMinor} currency={currency.code} minorUnit={currency.minor_unit} today={getBusinessTodayIso()}
              bankAccounts={accounts.map((account) => ({ value: account.id, label: account.name }))} startAccount={startAccount(accounts, "cash", advance.bankAccountId) || startAccount(accounts, "bank")} lockDate={getClosedUpTo(businessId, user.id)} />
          )}
        </PayrollViewActions>
      </PageHeader>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          <section aria-labelledby="advance-left" className="rounded-lg border border-border bg-surface-raised p-5">
            <h2 id="advance-left" className="text-base font-semibold">{posted ? <><span className="money">{money(advance.balanceMinor)}</span> left of <span className="money">{money(advance.amountMinor)}</span></> : <span className="money">{money(advance.amountMinor)}</span>}</h2>
            {posted && (
              <div role="progressbar" aria-label="Repaid" aria-valuemin={0} aria-valuemax={100} aria-valuenow={repaidPercent} aria-valuetext={`${money(recovered)} repaid`} className="mt-3 h-1.5 overflow-hidden rounded-full bg-border">
                <div className={cn("h-full rounded-full", advance.balanceMinor > 0 ? "bg-primary" : "bg-success")} style={{ width: `${repaidPercent}%` }} />
              </div>
            )}
            {history.length > 0 && (
              <div className="mt-4">
                <DetailsTable>
                  <thead><tr><th>Date</th><th>From</th><th className="text-right!">Amount</th><th className="text-right!">Left</th><th><span className="sr-only">Actions</span></th></tr></thead>
                  <tbody>
                    {history.map((event) => (
                      <tr key={event.id}>
                        <td>{formatDate(event.date)}</td>
                        <td>
                          {event.payslipId
                            ? <><Link href={`${base}/payslips/${event.payslipId}`} className="font-medium text-primary hover:underline">{periodLabel(event.period!)} salary</Link> <span className="tabular text-xs text-muted-foreground">{event.label}</span></>
                            : <>Repaid to {event.accountName}{event.label && <span className="text-xs text-muted-foreground"> · {event.label}</span>}</>}
                        </td>
                        <td className="money text-right">{money(event.amountMinor)}</td>
                        <td className="money text-right">{event.status === "draft" ? <StatusBadge status="draft" /> : money(event.balanceMinor)}</td>
                        <td className="w-20 text-right">{event.kind === "repayment" && <VoidRepaymentButton businessId={businessId} repaymentId={event.id} held={event.voidHold?.reason} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </DetailsTable>
              </div>
            )}
          </section>
          {files?.content}
        </div>
        <div className="space-y-5">
          <PartyDetailsCard title="Details" details={[
            ...(advance.bankAccountId ? paidFromDetails({ businessId, banking: getSourceBankingStatus(businessId, user.id, "employee_advance", advanceId), canOpen: hasActionPermission(businessId, user.id, "banking", "view") }) : [{ label: "Paid from", value: "Given earlier" }]),
            ...(advance.reference ? [{ label: "Reference", value: advance.reference }] : []),
            { label: "Deducted each month", value: advance.monthlyDeductionMinor ? money(advance.monthlyDeductionMinor) : "All at once" },
            { label: "Starts in", value: periodLabel(advance.deductFrom) },
            ...(advance.notes ? [{ label: "Notes", value: advance.notes, wide: true }] : []),
          ]} />
          {advance.status !== "draft" && canViewAccounting && (
            <DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "employee_advance", id: advanceId }, ...repayments.map((event) => ({ type: "employee_advance_repayment", id: event.id }))]} />
          )}
          <DocumentHistory businessId={businessId} userId={user.id} type="employee_advance" id={advanceId} />
        </div>
      </div>
    </div>
  );
}
