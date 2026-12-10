"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { Download, Ban, CheckCircle2, Edit } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatusBadge } from "@/components/status-badge";
import { PageHeader } from "@/components/page-header";
import { postPayslipAction, voidPayslipAction } from "@/modules/payroll/actions/payroll-actions";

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
  const [loading, setLoading] = useState(false);
  const { ask, dialog } = useConfirmDialog();

  const handlePost = async () => {
    setLoading(true);
    try {
      const res = await postPayslipAction(businessId, payslipId);
      if (res.error) {
        toast.error(res.error);
      } else {
        toast.success("Payslip posted.");
        router.refresh();
      }
    } catch {
      toast.error("The payslip could not be posted.");
    } finally {
      setLoading(false);
    }
  };

  const handleVoid = () => {
    ask({
      title: "Void payslip?",
      description:
        "Its journal entry is reversed. This cannot be undone.",
      confirmLabel: "Void payslip",
      tone: "danger",
      onConfirm: async () => {
        setLoading(true);
        try {
          const res = await voidPayslipAction(businessId, payslipId);
          if (res.error) {
            throw new Error(res.error);
          }
          toast.success("Payslip voided.");
          router.refresh();
        } finally {
          setLoading(false);
        }
      },
    });
  };

  const pdfUrl = `/api/businesses/${businessId}/documents/payslip/${payslipId}/pdf`;

  return (
    <>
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
          <Button permission={"export"} asChild variant="secondary" size="sm" className="h-8">
            <a href={pdfUrl} target="_blank" rel="noopener noreferrer">
              <Download className="size-3.5" /> Download PDF
            </a>
          </Button>

          {status === "draft" && (
            <>
              <Button press permission={"edit"} asChild variant="secondary" size="sm" className="h-8">
                <Link href={`/b/${businessId}/payroll/payslips/${payslipId}/edit`}>
                  <Edit className="size-3.5" /> Edit
                </Link>
              </Button>
              <Button permission={"post"} size="sm" onClick={handlePost} loading={loading} className="h-8">
                <CheckCircle2 className="size-3.5" /> Post to ledger
              </Button>
            </>
          )}

          {status === "posted" && (
            <Button press
              permission={"delete"}
              variant="secondary"
              size="sm"
              onClick={handleVoid}
              disabled={loading}
              className="h-8 text-danger hover:bg-danger/10 border-danger/30"
            >
              <Ban className="size-3.5" /> Void / unpost
            </Button>
          )}
      </PageHeader>
      {dialog}
    </>
  );
}
