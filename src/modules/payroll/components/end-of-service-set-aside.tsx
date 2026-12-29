"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTable, type PaginationState, type SortingState } from "@tanstack/react-table";
import { BookCheck, Undo2 } from "lucide-react";
import { useColumns } from "@/components/columns-dropdown";
import { EmptyState } from "@/components/empty-state";
import { ClientListPagination } from "@/components/list-pagination";
import { ListToolbar } from "@/components/list-toolbar";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { InfoTip } from "@/components/ui/info-tip";
import Link from "@/components/ui/link";
import { MonthInput } from "@/components/ui/month-input";
import { clientListTableFeatures } from "@/components/ui/table-features";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useTableDensity } from "@/components/use-table-density";
import { countLabel, formatDate, formatMoney } from "@/core/format";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import { addMinor } from "@/modules/accounting/calculations/money";
import { postGratuityAccrualAction, reverseGratuityAccrualAction } from "../actions/payroll-actions";
import { heldBeforeText } from "./end-of-service-text";
import { periodLabel } from "../payroll-periods";
import type { GratuityAccrualLine, GratuityAccrualPreview, GratuityAccrualRun } from "../services/gratuity-accrual-service";
import { saveAnswer } from "@/lib/action-result";

type Row = GratuityAccrualLine & { id: string };
type Cell<T> = { row: { original: T } };

const dash = <span className="text-muted-foreground">—</span>;

/** Gratuity put aside month by month: what the chosen month adds for each person, and the months done. */
export function EndOfServiceSetAside({ businessId, currency, preview, months, ledgerDifferenceMinor, canOpenJournal, serverSnapshot }: {
  businessId: string;
  currency: string;
  preview: GratuityAccrualPreview;
  months: GratuityAccrualRun[];
  /** What the balance sheet account holds beyond the employees' amounts, after an entry made by hand. */
  ledgerDifferenceMinor: number;
  canOpenJournal: boolean;
  serverSnapshot?: ColumnVisibility;
}) {
  const router = useRouter();
  const [navigating, startNavigation] = useTransition();
  const { density } = useTableDensity();
  const { ask, dialog } = useConfirmDialog();
  const money = (minor: number) => formatMoney(minor, currency);
  const { period, existing, laterPeriod, totalAmountMinor, heldBefore, accountNames } = preview;
  const month = periodLabel(period);
  const blocked = preview.lockedReason ?? (laterPeriod ? `${periodLabel(laterPeriod)} is set aside already. Undo later months before changing ${month}.` : null);
  const releases = totalAmountMinor < 0;

  const rows = useMemo<Row[]>(() => preview.lines.map((line) => ({ ...line, id: line.employeeId })), [preview.lines]);
  const { sorting, setPage, setPageSize, onSortingChange, buildPagination } = useUrlListState({ defaultDir: "asc" });
  const { pagination, paginationInfo } = buildPagination(rows.length);
  const columns = useMemo(() => {
    const amount = (accessorKey: "basicSalaryMinor" | "liabilityMinor" | "openingProvisionMinor" | "amountMinor", header: string, className = "") => ({
      accessorKey, header, meta: { numeric: true },
      cell: ({ row }: Cell<Row>) => <span className={cn("money", className, accessorKey === "amountMinor" && row.original.amountMinor < 0 && "text-danger")}>{formatMoney(row.original[accessorKey], currency)}</span>,
    });
    return [
      {
        accessorKey: "employeeName", header: "Employee", enableHiding: false,
        cell: ({ row }: Cell<Row>) => <Link href={`/b/${businessId}/payroll/end-of-service/${row.original.employeeId}`} className="font-medium text-primary hover:underline">{row.original.employeeName}</Link>,
      },
      { id: "code", header: "Employee ID", accessorFn: (row: Row) => row.employeeCode ?? "", meta: { defaultHidden: true }, cell: ({ row }: Cell<Row>) => row.original.employeeCode || dash },
      { id: "joiningDate", header: "Joined", accessorFn: (row: Row) => row.joiningDate ?? "", cell: ({ row }: Cell<Row>) => (row.original.joiningDate ? formatDate(row.original.joiningDate) : dash) },
      amount("basicSalaryMinor", "Basic salary"),
      amount("liabilityMinor", "Owed at month end"),
      amount("openingProvisionMinor", "Set aside before"),
      amount("amountMinor", "This month", "font-medium"),
      { id: "note", header: "Note", accessorFn: (row: Row) => row.note ?? "", meta: { wrap: true }, cell: ({ row }: Cell<Row>) => <span className="text-xs text-muted-foreground">{row.original.note}</span> },
    ];
  }, [businessId, currency]);
  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "gratuity-set-aside", businessId, serverSnapshot, columns });
  const table = useTable({ features: clientListTableFeatures, data: rows, columns, state: { sorting, pagination, columnVisibility, columnOrder }, onSortingChange });

  const setAside = () => ask({
    title: `${existing ? "Update what is set aside" : releases ? "Release gratuity" : "Set aside gratuity"} for ${month}?`,
    description: `${money(Math.abs(totalAmountMinor))} for ${countLabel(rows.length, "employee")}, dated ${formatDate(preview.accrualDate)}. ${releases ? "Lowers" : "Adds to"} ${accountNames.expense} and ${accountNames.provision}.${existing ? " The entry of the month is replaced." : ""}`,
    confirmLabel: existing ? "Update" : releases ? "Release" : "Set aside",
    tone: "primary",
    onConfirm: async () => {
      const result = await saveAnswer(postGratuityAccrualAction(businessId, period));
      if (result.error) throw new Error(result.error);
      toast.success(`${month} ${result.replaced ? "updated" : "set aside"}`);
      router.refresh();
    },
  });

  const undo = (run: GratuityAccrualRun) => ask(run.closed ? { title: `${periodLabel(run.period)} can't be undone now`, description: run.closed, tone: "warning" } : {
    title: `Undo ${periodLabel(run.period)}?`,
    description: `${money(run.totalAmountMinor)} is taken back, dated ${formatDate(run.accrualDate)}. The month can be set aside again.`,
    confirmLabel: "Undo",
    tone: "danger",
    onConfirm: async () => {
      const result = await saveAnswer(reverseGratuityAccrualAction(businessId, run.period));
      if (result.error) throw new Error(result.error);
      toast.success(`${periodLabel(run.period)} undone`);
      router.refresh();
    },
  });

  return (
    <>
      <ListToolbar>
        <MonthInput ariaLabel="Month" className="w-44" value={period} onValueChange={(next) => startNavigation(() => router.push(`/b/${businessId}/payroll/end-of-service?tab=set-aside&month=${next}`))} />
        <Badge tone={existing ? "success" : "neutral"}>{existing ? "Set aside" : "Not set aside"}</Badge>
        <InfoTip label="About setting gratuity aside" side="bottom">
          Doing this each month puts the cost in the month it was earned ({accountNames.expense}) and shows what you owe on the balance sheet ({accountNames.provision}). No money moves. The final payslip uses it up first. A small business may leave it out and book the whole cost when someone leaves.
        </InfoTip>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {rows.length > 0 && dropdown}
          {(rows.length > 0 || existing) && (
            <Button permission="post" variant={existing && existing.totalAmountMinor === totalAmountMinor ? "secondary" : "primary"} disabled={Boolean(blocked) || navigating} onClick={setAside}>
              <BookCheck className="size-4" /> {existing ? "Update" : releases ? `Release ${money(-totalAmountMinor)}` : `Set aside ${money(totalAmountMinor)}`}
            </Button>
          )}
        </div>
      </ListToolbar>
      {blocked && <Callout tone="warning" className="mb-3">{blocked}</Callout>}
      {heldBefore && <Callout className="mb-3">{heldBeforeText(heldBefore, money)}</Callout>}
      {ledgerDifferenceMinor !== 0 && !heldBefore && months.some((run) => run.status === "posted") && (
        <Callout tone="warning" className="mb-3">
          {accountNames.provision} holds {money(Math.abs(ledgerDifferenceMinor))} {ledgerDifferenceMinor > 0 ? "more" : "less"} than is set aside by employee. Look for a journal entry made by hand.
        </Callout>
      )}

      {rows.length > 0 ? (
        <ListTableCard>
          <DataTable table={table} density={density} framed={false} minWidth="min-w-table-xl" getRowHref={(row: Row) => `/b/${businessId}/payroll/end-of-service/${row.employeeId}`} />
          <TableTotalsBar
            count={rows.length}
            itemLabel="employees"
            metrics={[
              { label: "Owed at month end", value: money(preview.closingProvisionMinor) },
              { label: "Set aside before", value: money(addMinor([...rows.map((row) => row.openingProvisionMinor), heldBefore?.amountMinor ?? 0])) },
              { label: "This month", value: money(totalAmountMinor) },
            ]}
          />
          <ClientListPagination info={paginationInfo} onPageChange={setPage} onPageSizeChange={setPageSize} />
        </ListTableCard>
      ) : <EmptyState title={`Nothing to set aside for ${month}`} description="Gratuity builds up after one year of service, for employees with a joining date and a basic salary." />}

      {months.length > 0 && <Months businessId={businessId} currency={currency} months={months} canOpenJournal={canOpenJournal} onUndo={undo} />}
      {dialog}
    </>
  );
}

/** The months done, newest first. Only the last one can be undone: each month builds on the one before. */
function Months({ businessId, currency, months, canOpenJournal, onUndo }: { businessId: string; currency: string; months: GratuityAccrualRun[]; canOpenJournal: boolean; onUndo: (run: GratuityAccrualRun) => void }) {
  const { density } = useTableDensity();
  const [sorting, setSorting] = useState<SortingState>([]);
  const [{ pageIndex, pageSize }, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 25 });
  const latest = months.find((run) => run.status === "posted")?.id;
  const totalPages = Math.max(1, Math.ceil(months.length / pageSize));
  const page = Math.min(pageIndex, totalPages - 1);
  const columns = useMemo(() => [
    {
      accessorKey: "period", header: "Month",
      cell: ({ row }: Cell<GratuityAccrualRun>) => <Link className="font-medium text-primary hover:underline" href={`/b/${businessId}/payroll/end-of-service?tab=set-aside&month=${row.original.period}`}>{periodLabel(row.original.period)}</Link>,
    },
    { accessorKey: "accrualDate", header: "Date", cell: ({ row }: Cell<GratuityAccrualRun>) => formatDate(row.original.accrualDate) },
    { accessorKey: "employeeCount", header: "Employees", meta: { numeric: true } },
    { accessorKey: "totalAmountMinor", header: "Amount", meta: { numeric: true }, cell: ({ row }: Cell<GratuityAccrualRun>) => <span className="money">{formatMoney(row.original.totalAmountMinor, currency)}</span> },
    {
      id: "journal", header: "Journal entry", accessorFn: (run: GratuityAccrualRun) => run.entryNumber ?? "",
      cell: ({ row: { original: run } }: Cell<GratuityAccrualRun>) => (!run.journalEntryId ? dash
        : canOpenJournal ? <Link className="tabular text-primary hover:underline" href={`/b/${businessId}/accounting/journal/${run.journalEntryId}`}>{run.entryNumber ?? "View"}</Link>
        : run.entryNumber ? <span className="tabular">{run.entryNumber}</span> : dash),
    },
    { accessorKey: "status", header: "Status", cell: ({ row }: Cell<GratuityAccrualRun>) => <Badge tone={row.original.status === "posted" ? "success" : "neutral"}>{row.original.status === "posted" ? "Set aside" : "Undone"}</Badge> },
    {
      id: "actions", header: () => <span className="sr-only">Actions</span>, enableSorting: false, meta: { className: "text-right" },
      cell: ({ row }: Cell<GratuityAccrualRun>) => row.original.id === latest && (
        <Button permission="delete" variant="ghost" size="sm" aria-label={`Undo ${periodLabel(row.original.period)}`} onClick={() => onUndo(row.original)}><Undo2 className="size-3.5" /> Undo</Button>
      ),
    },
  ], [businessId, canOpenJournal, currency, latest, onUndo]);
  const table = useTable({ features: clientListTableFeatures, data: months, columns, state: { sorting, pagination: { pageIndex: page, pageSize } }, onSortingChange: setSorting });
  return (
    <section aria-label="Months done" className="mt-6">
      <h2 className="mb-2 text-base font-semibold">Months done</h2>
      <ListTableCard>
        <DataTable table={table} density={density} framed={false} minWidth="min-w-table-lg" />
        <ClientListPagination info={{ page: page + 1, pageSize, total: months.length, totalPages }} onPageChange={(next) => setPagination({ pageIndex: next - 1, pageSize })} onPageSizeChange={(size) => setPagination({ pageIndex: 0, pageSize: size })} />
      </ListTableCard>
    </section>
  );
}
