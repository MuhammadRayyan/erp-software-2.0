"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { TrendingUp } from "lucide-react";
import { ListRowActions } from "@/components/list-row-actions";
import { SimpleList, type SimpleListFilter } from "@/components/simple-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import Link from "@/components/ui/link";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatMoney, minorToDecimalString } from "@/core/format";
import { toast } from "@/lib/toast";
import { deleteSalaryAction } from "../actions/payroll-actions";
import { periodLabel } from "../payroll-periods";
import type { PayAdjustment, SalaryChange } from "../services/salary-service";
import { ChangeSalaryDialog, type KnownSalary, type SalaryDialogEmployee, type SalaryItemOption } from "./change-salary-dialog";
import { saveAnswer } from "@/lib/action-result";

type DialogProps = { businessId: string; employee: SalaryDialogEmployee; salaries: readonly KnownSalary[]; fromPeriod: string; items: SalaryItemOption[]; currency: string; minorUnit: number; today: string };

/** "Change salary", or "Set salary" for someone who has none yet. */
export function ChangeSalaryButton({ variant = "secondary", ...props }: DialogProps & { variant?: "primary" | "secondary" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button permission="edit" variant={variant} size="sm" onClick={() => setOpen(true)}><TrendingUp className="size-4" /> {props.salaries.length ? "Change salary" : "Set salary"}</Button>
      {open && <ChangeSalaryDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

const TYPE_FILTER: SimpleListFilter<PayAdjustment> = {
  key: "type", label: "Type", all: "All types", options: [{ value: "earnings", label: "Bonuses and other pay" }, { value: "deduction", label: "Deductions" }], matches: (row, value) => row.type === value,
};
const adjustmentText = (row: PayAdjustment) => `${row.item} ${row.description ?? ""} ${periodLabel(row.period)} ${row.payslipNumber ?? ""}`;

/** The salary tab: every salary with the month it started, and what came on top of it or off it. */
export function EmployeeSalary({ history, adjustments, serverSnapshot, ...props }: DialogProps & {
  /** Newest first, each against the one before. */
  history: SalaryChange[];
  adjustments: PayAdjustment[];
  serverSnapshot?: ColumnVisibility;
}) {
  const { businessId, currency, minorUnit } = props;
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  const [editing, setEditing] = useState<SalaryChange | null>(null);
  const money = (minor: number) => formatMoney(minor, currency, minorUnit);
  const filters = useMemo(() => [
    { key: "category", label: "Month", all: "All months", options: [...new Set(adjustments.map((row) => row.period))].map((value) => ({ value, label: periodLabel(value) })), matches: (row, value) => row.period === value } satisfies SimpleListFilter<PayAdjustment>,
    TYPE_FILTER,
  ], [adjustments]);
  const base = `/b/${businessId}/payroll`;

  const columns = useMemo(() => [
    { accessorKey: "period", header: "Month", cell: ({ row }: any) => periodLabel(row.original.period) },
    { accessorKey: "item", header: "Item", enableHiding: false, cell: ({ row }: any) => <span className="font-medium">{row.original.item}</span> },
    { accessorKey: "description", header: "Note", meta: { className: "text-muted-foreground" }, cell: ({ row }: any) => row.original.description || "—" },
    {
      accessorKey: "payslipNumber", header: "Payslip",
      cell: ({ row }: any) => (row.original.payslipId ? <Link href={`${base}/payslips/${row.original.payslipId}`} className="tabular text-primary hover:underline">{row.original.payslipNumber}</Link>
        : <Link href={`${base}/payslips?month=${row.original.period}`} className="text-muted-foreground hover:text-primary hover:underline">Not made</Link>),
    },
    {
      id: "amount", accessorFn: (row: PayAdjustment) => (row.type === "deduction" ? -1 : 1) * (row.amountMinor ?? 0), header: "Amount", meta: { numeric: true },
      cell: ({ row }: any) => (row.original.amountMinor === null ? <span className="text-muted-foreground">—</span> : <span className="money">{row.original.type === "deduction" && "-"}{formatMoney(row.original.amountMinor, currency, minorUnit)}</span>),
    },
  ], [base, currency, minorUnit]);

  const askToDelete = (salary: SalaryChange) => ask({
    title: `Delete the salary from ${periodLabel(salary.fromPeriod)}?`,
    description: `${salary === history.at(-1) ? `Months before ${periodLabel(history.at(-2)!.fromPeriod)} then have no salary.` : "The salary before it goes on."} Payslips already made keep what they paid.`,
    confirmLabel: "Delete salary",
    tone: "danger",
    onConfirm: async () => {
      const result = await saveAnswer(deleteSalaryAction(businessId, salary.id));
      if (result.error) throw new Error(result.error);
      toast.success("Salary deleted");
      router.refresh();
    },
  });

  return (
    <div className="space-y-8">
      <section aria-label="Salary history">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Salary history</h2>
          <ChangeSalaryButton {...props} variant="primary" />
        </div>
        {history.length > 0 ? (
          <div className="data-panel overflow-x-auto">
            <table className="data-table min-w-table-md">
              <thead><tr><th>From</th><th className="text-right!">Basic salary</th><th className="text-right!">Allowances</th><th className="text-right!">Monthly salary</th><th className="text-right!">Change</th><th>Reason</th><th className="w-20"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {history.map((salary) => (
                  <tr key={salary.id}>
                    <td className="font-medium">{periodLabel(salary.fromPeriod)}{salary.state !== "past" && <Badge tone={salary.state === "current" ? "success" : "info"} className="ml-2">{salary.state === "current" ? "Now" : "Coming"}</Badge>}</td>
                    <td className="money text-right">{money(salary.basicMinor)}</td>
                    <td className="money text-right text-muted-foreground" title={salary.items.filter((item) => item.kind !== "basic" && item.type === "earnings").map((item) => `${item.name} ${money(item.amountMinor)}`).join("\n")}>{money(salary.monthlyMinor - salary.basicMinor)}</td>
                    <td className="money text-right font-semibold">{money(salary.monthlyMinor)}</td>
                    <td className="money text-right">{salary.changeMinor === null ? <span className="text-muted-foreground">—</span> : <>{salary.changeMinor > 0 && "+"}{money(salary.changeMinor)}</>}</td>
                    <td className="max-w-60 truncate text-muted-foreground">{salary.reason || (salary.changeMinor === null ? "First salary" : "—")}</td>
                    <td className="text-right"><ListRowActions name={`the salary from ${periodLabel(salary.fromPeriod)}`} onEdit={() => setEditing(salary)} onDelete={() => askToDelete(salary)} deletePermission="edit" canDelete={history.length > 1} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="rounded-lg border border-dashed border-border-strong bg-surface py-10 text-center text-sm text-muted-foreground">No salary set</p>}
      </section>

      <section aria-label="Bonuses and deductions">
        <h2 className="mb-3 text-base font-semibold">Bonuses and deductions</h2>
        {adjustments.length > 0 ? (
          <SimpleList storageKey="employee-adjustments" businessId={businessId} serverSnapshot={serverSnapshot} rows={adjustments} columns={columns} noun="entries" searchText={adjustmentText} filters={filters} minWidth="min-w-table-md"
            csv={[
              { header: "Month", accessorKey: "period" }, { header: "Item", accessorKey: "item" }, { header: "Note", accessorFn: (row) => row.description ?? "" }, { header: "Payslip", accessorFn: (row) => row.payslipNumber ?? "" },
              { header: "Amount", accessorFn: (row) => (row.amountMinor === null ? "" : minorToDecimalString(row.type === "deduction" ? -row.amountMinor : row.amountMinor, currency)) },
            ]} />
        ) : <p className="rounded-lg border border-dashed border-border-strong bg-surface py-10 text-center text-sm text-muted-foreground">No bonuses or deductions yet</p>}
      </section>
      {editing && <ChangeSalaryDialog {...props} editId={editing.id} fromPeriod={editing.fromPeriod} onClose={() => setEditing(null)} />}
      {dialog}
    </div>
  );
}
