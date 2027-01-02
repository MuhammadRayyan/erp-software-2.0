"use client";

import { DetourLink } from "@/components/detour-link";
import type { ReactNode } from "react";
import { ListChecks, MoreHorizontal, Plus } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InfoTip } from "@/components/ui/info-tip";
import Link from "@/components/ui/link";

/** The top of the payslips page, the same for one month and for all of them. */
export function PayslipsHeader({ businessId, month, children }: { businessId: string; month?: string; children?: ReactNode }) {
  const base = `/b/${businessId}/payroll`;
  return (
    <PageHeader title="Payslips" badges={
      <InfoTip label="How payslips work">
        Everyone&apos;s pay is worked out from their salary, their leave and any advance due. Open a row to add overtime, a bonus or a deduction. Posting adds the pay to your salary cost and to Payroll Payable, what you owe your staff. Paying it takes it off Payroll Payable and out of your bank.
      </InfoTip>
    }>
      {children}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="secondary" size="icon" aria-label="More"><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem permission="create" asChild><DetourLink back="cancel" href={`${base}/payslips/new${month ? `?period=${month}` : ""}`}><Plus className="size-4 text-muted-foreground" /> New payslip</DetourLink></DropdownMenuItem>
          <DropdownMenuItem asChild><Link href={`${base}/items`}><ListChecks className="size-4 text-muted-foreground" /> Payslip items</Link></DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </PageHeader>
  );
}
