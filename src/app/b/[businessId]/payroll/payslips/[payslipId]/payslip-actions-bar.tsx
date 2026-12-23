"use client";

import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { DocumentViewActions } from "@/components/document-view-actions";
import { PostDocumentButton } from "@/components/documents/post-document-button";
import { StatusBadge } from "@/components/status-badge";
import { PageHeader } from "@/components/page-header";
import { deleteDraftPayslipAction, postPayslipAction, voidPayslipAction } from "@/modules/payroll/actions/payroll-actions";

interface PayslipActionsBarProps {
  businessId: string;
  payslipId: string;
  payslipNumber: string;
  status: "draft" | "posted" | "void";
  journalEntryId?: string | null;
}

export function PayslipActionsBar({
  businessId,
  payslipId,
  payslipNumber,
  status,
  journalEntryId,
}: PayslipActionsBarProps) {
  const router = useRouter();
  const listHref = `/b/${businessId}/payroll/payslips`;

  return (
    <PageHeader
      className="print:hidden!"
      title={payslipNumber}
      titleClassName="tabular"
      badges={
        <>
          <StatusBadge status={status} />
          {journalEntryId && (
            <Link
              href={`/b/${businessId}/accounting/journal/${journalEntryId}`}
              className="text-xs text-primary hover:underline ml-2"
            >
              View journal entry
            </Link>
          )}
        </>
      }
    >
      <DocumentViewActions
        documentNumber={payslipNumber}
        documentType="Payslip"
        editHref={status === "draft" ? `${listHref}/${payslipId}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/payslip/${payslipId}/pdf`}
        extraPrimaryActions={status === "draft" ? <PostDocumentButton label="Post payslip" success="Payslip posted" action={() => postPayslipAction(businessId, payslipId)} /> : undefined}
        onVoid={status === "posted" ? {
          label: "Void",
          description: "Its journal entry is reversed. This cannot be undone.",
          action: async () => {
            const result = await voidPayslipAction(businessId, payslipId);
            if (result.error) return result;
            toast.success("Payslip voided");
            router.refresh();
          },
        } : undefined}
        onDelete={status === "draft" ? {
          label: "Delete draft",
          description: "This permanently removes the draft.",
          action: async () => {
            const result = await deleteDraftPayslipAction(businessId, payslipId);
            if (result.error) return result;
            toast.success("Draft payslip deleted");
            router.push(listHref);
          },
        } : undefined}
      />
    </PageHeader>
  );
}
