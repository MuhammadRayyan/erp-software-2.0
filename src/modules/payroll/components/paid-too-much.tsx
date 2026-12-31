"use client";

import { useRouter } from "next/navigation";
import { DetourLink } from "@/components/detour-link";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import Link from "@/components/ui/link";
import { formatMoney } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { voidPayslipAction } from "../actions/payroll-actions";
import { paidTooMuchText } from "../paid-too-much-text";
import type { PaidTooMuch } from "../services/corrections";

/**
 * Payslips that pay days after the last working day, each with what puts it
 * right: one not paid yet is voided and worked out again, a paid one is
 * corrected. A month not worked at all has nothing to be corrected to: its
 * payslip opens, and the final payslip takes it back.
 */
export function PaidTooMuchNotice({ businessId, currency, entries, onVoided, className }: { businessId: string; currency: string; entries: readonly PaidTooMuch[]; onVoided?: () => void; className?: string }) {
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  if (!entries.length) return null;
  const money = (minor: number) => formatMoney(minor, currency);
  const base = `/b/${businessId}/payroll/payslips`;
  const askToVoid = ({ payslipId, number, days, voidHold }: PaidTooMuch) => ask(voidHold ? { title: `${number} can't be cancelled now`, description: voidHold.reason, tone: "warning" } : {
    title: `Cancel ${number}?`,
    description: `It no longer counts, and any advance it deducted is owed again.${days > 0 ? " The month is then worked out again, up to the last working day." : ""} This can't be undone.`,
    confirmLabel: "Cancel",
    tone: "danger",
    onConfirm: async () => {
      const result = await saveAnswer(voidPayslipAction(businessId, payslipId));
      if (result.error) throw new Error(result.error);
      toast.success(`${number} cancelled`);
      router.refresh();
      onVoided?.();
    },
  });
  return (
    <>
      <Callout tone="warning" className={className}>
        <ul className="space-y-2">
          {entries.map((entry) => (
            <li key={entry.payslipId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <span className="min-w-0">{paidTooMuchText(entry, money)}</span>
              {!entry.isPaid ? <Button type="button" permission="delete" variant="secondary" size="sm" onClick={() => askToVoid(entry)}>Cancel {entry.number}</Button>
                : entry.dueMinor > 0 ? <Button permission={["edit", "post"]} variant="secondary" size="sm" asChild><DetourLink href={`${base}/${entry.payslipId}/edit`}>Edit {entry.number}</DetourLink></Button>
                  : <Button variant="secondary" size="sm" asChild><Link href={`${base}/${entry.payslipId}`}>Open {entry.number}</Link></Button>}
            </li>
          ))}
        </ul>
      </Callout>
      {dialog}
    </>
  );
}
