import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { DetailsSection, DetailsTable, DocumentDetails } from "@/components/documents/document-details";
import { AmendedBadge } from "@/components/documents/posting-history";
import { DocumentHistory } from "@/modules/history/components/document-history";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import Link from "@/components/ui/link";
import { formatDate, formatMoney } from "@/core/format";
import { hasActionPermission } from "@/core/permissions/permissions";
import { requireModule } from "@/core/permissions/require-module";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { PayrollViewActions } from "@/modules/payroll/components/payroll-view-actions";
import { periodLabel } from "@/modules/payroll/payroll-periods";
import { getPayslipWithLines } from "@/modules/payroll/services/payslip-service";

export default async function PayslipPage({ params }: {
  params: Promise<{ businessId: string; payslipId: string }>;
}) {
  const { businessId, payslipId } = await params;
  const { user, access } = await requireModule(businessId, "payroll");
  const record = getPayslipWithLines(businessId, user.id, payslipId);
  if (!record) notFound();
  const { payslip, employee, advances, payments, edits, voidHold } = record;
  const bundle = getDocumentViewData(businessId, user.id, access.business.name, access.business.currency, "payslip", payslipId);
  const base = `/b/${businessId}/payroll`;
  const money = (minor: number) => formatMoney(minor, access.business.currency);
  const canViewAccounting = hasActionPermission(businessId, user.id, "accounting", "view");

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Payslips", href: `${base}/payslips` }, { label: payslip.payslipNumber }]} />
      <PageHeader
        stacked
        className="print:hidden!"
        title={payslip.payslipNumber}
        titleClassName="tabular"
        badges={<><StatusBadge status={payslip.payStatus} /><AmendedBadge times={edits} /></>}
        meta={
          <>
            <p className="mt-2 font-medium"><Link href={`${base}/employees/${employee.id}`} className="hover:text-primary hover:underline">{employee.name}</Link></p>
            <p className="mt-1 text-sm text-muted-foreground">{payslip.lastDay && "Final payslip, "}{periodLabel(payslip.period)}</p>
            <p className="money mt-3 text-xl font-semibold">{money(payslip.netAmountMinor)}</p>
            {payslip.payStatus === "partially_paid" && <p className="mt-1 text-sm text-muted-foreground">{money(payslip.balanceMinor)} to pay</p>}
            {payments.filter((payment) => payment.isDraft).map((payment) => <p key={payment.id} className="mt-1 text-sm"><Link href={`${base}/payments/${payment.id}`} className="text-primary hover:underline">Draft payment {payment.paymentNumber}</Link></p>)}
          </>
        }
      >
        <PayrollViewActions
          businessId={businessId} kind="payslip" id={payslipId} number={payslip.payslipNumber} status={payslip.documentStatus} isFinal={payslip.lastDay !== null} voidHold={voidHold}
          pdfHref={`/api/businesses/${businessId}/documents/payslip/${payslipId}/pdf`}
          payHref={payslip.balanceMinor > 0 ? `${base}/payments/new?payslips=${payslipId}` : undefined}
        />
      </PageHeader>
      <DocumentViewLayout
        data={bundle.data} settings={bundle.settings} variant={bundle.variant} pdfUrl={bundle.pdfUrl} templatePicker={bundle.templatePicker} documentNumber={payslip.payslipNumber}
        extraTabs={attachmentsTab(businessId, user.id, access, "payslip", payslipId)}
      >
        <DocumentDetails>
          {(payments.length > 0 || payslip.settledMinor > 0) && (
            <DetailsSection title="Payments">
              <DetailsTable>
                <thead><tr><th>Payment</th><th>Date</th><th>Paid from</th><th className="text-right!">Amount</th></tr></thead>
                <tbody>
                  {payslip.settledMinor > 0 && <tr><td colSpan={3}>Paid before salary payments were kept here</td><td className="money text-right">{money(payslip.settledMinor)}</td></tr>}
                  {payments.map((payment) => (
                    <tr key={payment.id}>
                      <td><Link href={`${base}/payments/${payment.id}`} className="tabular font-medium text-primary hover:underline">{payment.paymentNumber}</Link>{payment.isDraft && <span className="ml-2"><StatusBadge status="draft" /></span>}</td>
                      <td>{formatDate(payment.date)}</td>
                      <td>{payment.accountName}</td>
                      <td className="money text-right">{money(payment.amountMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </DetailsTable>
            </DetailsSection>
          )}
          {advances.length > 0 && (
            <DetailsSection title="Advances">
              <DetailsTable>
                <thead><tr><th>Advance</th><th>Given</th><th className="text-right!">Amount</th><th className="text-right!">Deducted here</th><th className="text-right!">Left</th></tr></thead>
                <tbody>
                  {advances.map((advance) => (
                    <tr key={advance.id}>
                      <td><Link href={`${base}/advances/${advance.id}`} className="tabular font-medium text-primary hover:underline">{advance.advanceNumber}</Link></td>
                      <td>{formatDate(advance.date)}</td>
                      <td className="money text-right">{money(advance.amountMinor)}</td>
                      <td className="money text-right">{money(advance.deductedMinor)}</td>
                      <td className="money text-right">{money(advance.balanceAfterMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </DetailsTable>
            </DetailsSection>
          )}
          {payslip.documentStatus !== "draft" && canViewAccounting && <DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "payslip", id: payslipId }]} />}
          <DocumentHistory businessId={businessId} userId={user.id} type="payslip" id={payslipId} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}
