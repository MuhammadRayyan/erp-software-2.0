"use client";

import { useRouter } from "next/navigation";
import { ListRowActions } from "@/components/list-row-actions";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { countLabel, formatDate } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { deleteStatementImportAction } from "./actions";
import type { StatementImportRow } from "./statement-service";

/** The files imported into an account. A wrong one can be taken back, as far as nothing stands on its lines. */
export function StatementImportHistory({ businessId, accountId, imports }: { businessId: string; accountId: string; imports: StatementImportRow[] }) {
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  if (!imports.length) return null;

  function remove(item: StatementImportRow) {
    const kept = item.line_count - item.free_count;
    ask({
      title: `Delete import ${item.file_name}?`,
      description: `${item.free_count ? `${countLabel(item.free_count, "line")} ${item.free_count === 1 ? "is" : "are"} deleted. ` : ""}${kept ? `${countLabel(kept, "line")} in use ${kept === 1 ? "stays" : "stay"}. ` : ""}Your books stay as they are.`,
      confirmLabel: "Delete import",
      tone: "danger",
      onConfirm: async () => {
        const answer = await saveAnswer(deleteStatementImportAction(businessId, accountId, item.id));
        if (answer.error) throw new Error(answer.error);
        toast.success(`${countLabel(answer.deletedCount ?? 0, "line")} deleted`);
        router.refresh();
      },
    });
  }

  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">Import history</h2>
      <div className="data-panel">
        <table className="data-table phone-rows min-w-table-lg">
          <thead><tr><th>Imported</th><th>File</th><th className="text-right!">Lines</th><th className="text-right!">Already there</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {imports.map((item) => (
              <tr key={item.id}>
                <td data-place="detail" className="whitespace-nowrap">{formatDate(item.created_at)}</td>
                <td data-place="name" className="col-name">{item.file_name}</td>
                <td data-place="amount" className="tabular text-right">{item.imported_count}</td>
                <td className="tabular text-right">{item.duplicate_count}</td>
                <td data-place="actions" className="col-actions w-14 text-right">
                  <ListRowActions name={`import ${item.file_name}`} deletePermission="delete" onDelete={() => remove(item)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {dialog}
    </section>
  );
}
