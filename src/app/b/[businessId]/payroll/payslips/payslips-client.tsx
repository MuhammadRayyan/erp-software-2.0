"use client";

import { useState } from "react";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { BookCheck, FileSpreadsheet, Play, Plus } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { type PayslipRecord, type EmployeeRecord } from "@/modules/payroll/services/payroll-service";
import { PayslipTable } from "@/modules/payroll/payslip-table";
import { PayRunDialog } from "./pay-run-dialog";
import { WpsExportDialog } from "./wps-export-dialog";

interface PayslipsClientProps {
  businessId: string;
  payslips: PayslipRecord[];
  employees: EmployeeRecord[];
  currency?: string;
  serverSnapshot?: ColumnVisibility;
}

export function PayslipsClient({ businessId, payslips, employees, currency, serverSnapshot }: PayslipsClientProps) {
  const router = useRouter();
  const [payRunOpen, setPayRunOpen] = useState(false);
  const [wpsOpen, setWpsOpen] = useState(false);
  const newPayslipButton = (
    <Button permission="create" asChild>
      <Link href={`/b/${businessId}/payroll/payslips/new`}>
        <Plus className="size-4" /> New payslip
      </Link>
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Payslips"
      >
        <Button permission="export" variant="secondary" onClick={() => setWpsOpen(true)}>
          <FileSpreadsheet className="size-4 text-primary" /> Export WPS (.SIF)
        </Button>
        <Button press permission="create" variant="secondary" onClick={() => setPayRunOpen(true)}>
          <Play className="size-4 text-primary" /> Generate pay run
        </Button>
        <Button press permission="post" variant="secondary" asChild>
          <Link href={`/b/${businessId}/payroll/gratuity`}>
            <BookCheck className="size-4 text-primary" /> Post gratuity accrual
          </Link>
        </Button>
        {newPayslipButton}
      </PageHeader>
      {payslips.length === 0 ? (
        <EmptyState title="No payslips yet" action={newPayslipButton} />
      ) : (
        <PayslipTable
          businessId={businessId}
          serverSnapshot={serverSnapshot}
          payslips={payslips}
          currency={currency}
        />
      )}

      <PayRunDialog
        businessId={businessId}
        employees={employees}
        currency={currency}
        open={payRunOpen}
        onOpenChange={setPayRunOpen}
        onGenerated={() => router.refresh()}
      />

      <WpsExportDialog
        businessId={businessId}
        currency={currency}
        open={wpsOpen}
        onOpenChange={setWpsOpen}
      />
    </>
  );
}
