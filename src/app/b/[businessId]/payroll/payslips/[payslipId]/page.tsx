import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { getPayslipWithLines } from "@/modules/payroll/services/payroll-service";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { DocumentDetails } from "@/components/documents/document-details";
import { hasActionPermission } from "@/core/permissions/permissions";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PayslipActionsBar } from "./payslip-actions-bar";

export const metadata = {
  title: "Payslip details - Payroll",
};

export default async function PayslipDetailPage({
  params,
}: {
  params: Promise<{ businessId: string; payslipId: string }>;
}) {
  const { businessId, payslipId } = await params;
  const { user, access } = await requireModule(businessId, "payroll");

  const record = getPayslipWithLines(businessId, user.id, payslipId);
  if (!record) notFound();

  const { payslip } = record;
  const bundle = getDocumentViewData(businessId, user.id, access.business.name, access.business.currency, "payslip", payslipId);

  return (
    <div className="page-container space-y-6">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Payroll", href: `/b/${businessId}/payroll/employees` },
          { label: "Payslips", href: `/b/${businessId}/payroll/payslips` },
          { label: payslip.payslipNumber },
        ]}
      />

      {/* Top action bar */}
      <PayslipActionsBar
        businessId={businessId}
        payslipId={payslip.id}
        payslipNumber={payslip.payslipNumber}
        status={payslip.documentStatus}
        journalEntryId={payslip.journalEntryId}
      />

      <DocumentViewLayout data={bundle.data} settings={bundle.settings} variant={bundle.variant} pdfUrl={bundle.pdfUrl} templatePicker={bundle.templatePicker} documentNumber={payslip.payslipNumber}>
        {payslip.documentStatus !== "draft" && hasActionPermission(businessId, user.id, "accounting", "view") && (
          <DocumentDetails>
            <DocumentJournalEntries businessId={businessId} userId={user.id} currency={access.business.currency} sources={[{ type: "payslip", id: payslipId }]} />
          </DocumentDetails>
        )}
      </DocumentViewLayout>
    </div>
  );
}
