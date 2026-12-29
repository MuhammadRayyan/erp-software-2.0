"use client";

import { useRouter } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { ListRowActions } from "@/components/list-row-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import Link from "@/components/ui/link";
import { formatDate, formatMoney } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { deleteOpenReconciliationAction, undoReconciliationAction } from "./actions";
import type { ReconciliationRow } from "./reconciliation-service";
import { BANK_SAID } from "./words";

/** "Undo" for the newest completed reconciliation: asks, then opens it again. */
function useUndoReconciliation(businessId: string, accountId: string, openDate?: string) {
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  const undo = (id: string, statementDate: string) => ask({
    title: `Undo the reconciliation of ${formatDate(statementDate)}?`,
    description: `It is open again, and what is matched stays matched.${openDate ? ` The one open now, of ${formatDate(openDate)}, goes.` : ""}`,
    confirmLabel: "Undo",
    tone: "warning",
    onConfirm: async () => {
      const answer = await saveAnswer(undoReconciliationAction(businessId, accountId, id));
      if (answer.error) throw new Error(answer.error);
      toast.success("Reconciliation is open again");
      router.push(`/b/${businessId}/banking/accounts/${accountId}/reconcile?reconciliationId=${id}${answer.notYet?.length ? `&notYet=${answer.notYet.join(",")}` : ""}`);
      router.refresh();
    },
  });
  return { undo, dialog };
}

export function UndoReconciliationButton({ businessId, accountId, reconciliationId, statementDate, openDate }: { businessId: string; accountId: string; reconciliationId: string; statementDate: string; /** Of the reconciliation open meanwhile. */ openDate?: string }) {
  const { undo, dialog } = useUndoReconciliation(businessId, accountId, openDate);
  return <><Button permission="post" variant="secondary" onClick={() => undo(reconciliationId, statementDate)}><RotateCcw className="size-4" /> Undo</Button>{dialog}</>;
}

/** The reconciliations of an account: an open one can be deleted, the newest completed one undone. */
export function ReconciliationList({ businessId, accountId, currency, rows }: { businessId: string; accountId: string; currency: string; rows: ReconciliationRow[] }) {
  const router = useRouter();
  const { undo, dialog } = useUndoReconciliation(businessId, accountId, rows.find((row) => row.status === "draft")?.statement_date);
  async function remove() {
    const answer = await saveAnswer(deleteOpenReconciliationAction(businessId, accountId));
    if (answer.error) return toast.error(answer.error);
    toast.success("Open reconciliation deleted");
    router.refresh();
  }
  return (
    <div className="data-panel">
      <table className="data-table phone-rows min-w-table-lg">
        <thead><tr><th>Statement date</th><th className="text-right!">{BANK_SAID}</th><th>Status</th><th className="text-right!">Matched lines</th><th>Completed</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td data-place="name" className="whitespace-nowrap"><Link href={`/b/${businessId}/banking/accounts/${accountId}/reconcile?reconciliationId=${row.id}`} className="font-medium text-primary hover:underline">{formatDate(row.statement_date)}</Link></td>
              <td data-place="amount" className="money text-right">{formatMoney(row.statement_ending_balance_minor, currency)}</td>
              <td data-place="status"><Badge tone={row.status === "completed" ? "success" : "warning"}>{row.status === "completed" ? "Completed" : "Open"}</Badge></td>
              <td className="tabular text-right">{row.status === "completed" ? row.item_count : "—"}</td>
              <td>{row.completed_at ? formatDate(row.completed_at) : "—"}</td>
              <td data-place="actions" className="col-actions w-14 text-right">
                <ListRowActions
                  name={`reconciliation of ${formatDate(row.statement_date)}`}
                  deletePermission="create"
                  onDelete={row.status === "draft" ? () => void remove() : undefined}
                  menu={row.can_undo ? <DropdownMenuItem permission="post" onSelect={() => undo(row.id, row.statement_date)}><RotateCcw className="size-4" /> Undo</DropdownMenuItem> : undefined}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {dialog}
    </div>
  );
}
