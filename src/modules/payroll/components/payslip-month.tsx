"use client";

import { DetourLink } from "@/components/detour-link";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { RESUME } from "@/lib/way-back";
import { useTable, type RowSelectionState } from "@tanstack/react-table";
import { Banknote, CheckCircle2, PencilLine, Plus } from "lucide-react";
import { BatchActionBar } from "@/components/batch-action-bar";
import { selectionColumn } from "@/components/batch/selection-column";
import { useColumns } from "@/components/columns-dropdown";
import { EmptyState } from "@/components/empty-state";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ClientListPagination } from "@/components/list-pagination";
import { ActiveFiltersRow, FilterChip, ListToolbar, SearchInput, StatusFilterSelect, ToolbarSelect } from "@/components/list-toolbar";
import { useActionPermission } from "@/components/permissions-provider";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { Button } from "@/components/ui/button";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { InfoTip } from "@/components/ui/info-tip";
import Link from "@/components/ui/link";
import { MonthInput } from "@/components/ui/month-input";
import { clientListTableFeatures } from "@/components/ui/table-features";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useTableDensity } from "@/components/use-table-density";
import { formatDate, formatMoney, minorToDecimalString } from "@/core/format";
import { useUrlListState } from "@/hooks/use-url-list-state";
import type { CsvColumn } from "@/lib/export-csv";
import { PAY_METHOD_LABELS, type PayMethod } from "../payroll-input";
import { periodLabel } from "../payroll-periods";
import { wagesDueOn } from "../payroll-rules";
import type { MonthRow, PayrollMonth } from "../services/payroll-month-service";
import { EnterAmountsDialog } from "./enter-amounts-dialog";
import { MonthPaySheet } from "./month-pay-sheet";
import { PaySalariesDialog } from "./pay-salaries-dialog";
import { monthHref } from "./payslip-table";
import { PayslipsHeader } from "./payslips-header";
import { PostMonthDialog } from "./post-month-dialog";

const STATUSES = ["not_made", "no_salary", "draft", "unpaid", "partially_paid", "paid"];
const CHANGED = "changed", TO_CHECK = "to_check";

type Row = MonthRow;
const isOpen = (row: MonthRow) => row.status === "not_made" || row.status === "draft";
/** Another net pay than last month, by more than rounding. */
const hasChanged = (row: MonthRow) => row.lastNetMinor !== null && Math.abs(row.netMinor - row.lastNetMinor) >= 100;

/**
 * The payslips of one month: a row for everyone employed in it, with or
 * without a payslip, and one for each further payslip of theirs. A row opens
 * the panel where what is different this month is typed; the button above does
 * the next thing to do.
 */
export function PayslipMonth({ businessId, month, currency, minorUnit, today, bankAccounts, usualAccounts, approvalLimit, setsGratuityAside, serverSnapshot }: {
  businessId: string;
  month: PayrollMonth;
  currency: string;
  minorUnit: number;
  today: string;
  bankAccounts: { value: string; label: string; isCash: boolean }[];
  /** What each way of paying starts with. */
  usualAccounts: Record<PayMethod, string>;
  approvalLimit: number | null;
  /** Gratuity was booked for an earlier month, so it is offered for this one. */
  setsGratuityAside: boolean;
  serverSnapshot?: ColumnVisibility;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const { density } = useTableDensity();
  const { query, state, status, departmentId, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters, buildPagination } = useUrlListState({ defaultSort: "name", defaultDir: "asc" });
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const base = `/b/${businessId}/payroll`;

  const canEdit = useActionPermission("edit");
  const canAct = useActionPermission(["create", "post"]);
  const canCreate = useActionPermission("create");
  const all = month.rows;
  const departments = useMemo(() => [...new Map(all.flatMap((row) => (row.departmentId ? [[row.departmentId, row.department!] as const] : []))).entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)), [all]);
  const rows = useMemo(() => {
    const words = query.trim().toLowerCase();
    return all.filter((row) => (!status || (status === CHANGED ? hasChanged(row) : status === TO_CHECK ? Boolean(row.note) : row.status === status))
      && (!departmentId || row.departmentId === departmentId)
      && (!words || [row.name, row.code, row.designation, row.department, row.payslip?.number].filter(Boolean).join(" ").toLowerCase().includes(words)));
  }, [all, departmentId, query, status]);
  // Back from completing somebody's bank details: the Pay window is open again.
  const resuming = useSearchParams().has(RESUME);
  /** What was made for days after somebody left is put right first; ticked by hand it can still be paid. */
  const isLeftOut = (row: Row) => row.toPayMinor > 0 && row.tooMuch !== null;
  const [dialog, setDialog] = useState<{ kind: "enter" | "post" | "pay"; rows: Row[]; leftOut?: Row[] } | null>(() => {
    const unpaid = resuming && canAct ? rows.filter((row) => row.toPayMinor > 0 && !row.tooMuch) : [];
    return unpaid.length ? { kind: "pay", rows: unpaid, leftOut: rows.filter(isLeftOut) } : null;
  });

  // A further payslip has no panel: it is an ordinary payslip of its own.
  const open = useCallback((row: Row) => (row.isExtra ? router.push(`${base}/payslips/${row.payslip!.id}`) : setOpenId(row.employeeId)), [base, router]);

  const columns: any[] = useMemo(() => {
    const money = (key: string, header: string, of: (row: Row) => number | null, options: { sign?: string; defaultHidden?: boolean; strong?: boolean } = {}) => ({
      id: key, accessorFn: of, header, meta: { numeric: true, defaultHidden: options.defaultHidden },
      cell: ({ row }: any) => {
        const minor = of(row.original);
        return minor ? <span className={options.strong ? "money font-semibold" : "money"}>{options.sign}{formatMoney(minor, currency, minorUnit)}</span> : <span className="text-muted-foreground">—</span>;
      },
    });
    const text = (key: keyof Row, header: string) => ({ accessorKey: key, header, meta: { className: "text-muted-foreground", defaultHidden: true }, cell: ({ row }: any) => row.original[key] || "—" });
    return [
      ...(canAct ? [selectionColumn<Row>((row) => row.name)] : []),
      {
        accessorKey: "name", header: "Employee", enableHiding: false, meta: { name: true },
        cell: ({ row: { original: row } }: any) => (
          <span className="flex max-w-64 items-baseline gap-2">
            <button type="button" title={row.name} data-month-row={row.id} className="truncate font-medium text-primary hover:underline" onClick={() => open(row)}>{row.name}</button>
            {row.isExtra && <span className="tabular shrink-0 text-xs text-muted-foreground">{row.payslip.number}</span>}
          </span>
        ),
      },
      text("code", "Employee ID"), text("department", "Department"), text("designation", "Designation"),
      { id: "payMethod", accessorFn: (row: Row) => PAY_METHOD_LABELS[row.payMethod], header: "Paid by", meta: { className: "text-muted-foreground", defaultHidden: true } },
      {
        id: "payslip", accessorFn: (row: Row) => row.payslip?.number ?? "", header: "Payslip", meta: { defaultHidden: true },
        cell: ({ row }: any) => (row.original.payslip ? <Link href={`${base}/payslips/${row.original.payslip.id}`} className="tabular text-primary hover:underline">{row.original.payslip.number}</Link> : <span className="text-muted-foreground">—</span>),
      },
      {
        ...money("salary", "Salary", (row) => row.salaryMinor),
        cell: ({ row }: any) => (row.original.hasNoSalary && !row.original.payslip
          ? canEdit ? <DetourLink href={`${base}/employees/${row.original.employeeId}?tab=salary`} className="text-primary hover:underline">Set salary</DetourLink> : <span className="text-muted-foreground">—</span>
          : row.original.isExtra && !row.original.salaryMinor ? <span className="text-muted-foreground">—</span>
          : <span className="money">{formatMoney(row.original.salaryMinor, currency, minorUnit)}{row.original.days && <span className="block text-xs text-muted-foreground">{row.original.days}</span>}</span>),
      },
      ...month.items.map((item) => money(`item-${item.id}`, item.name, (row) => row.items[item.id] ?? 0, { sign: item.type === "deduction" ? "-" : "", defaultHidden: true })),
      money("additions", "Additions", (row) => row.additionsMinor),
      money("deductions", "Deductions", (row) => row.deductionsMinor, { sign: "-" }),
      money("advances", "Of which advances", (row) => row.advancesMinor, { sign: "-", defaultHidden: true }),
      {
        // On a phone too: what somebody gets says more than the salary.
        ...money("net", "Net pay", (row) => row.netMinor), meta: { numeric: true, phone: "amount" },
        cell: ({ row }: any) => (
          <span className="inline-flex items-center gap-1.5">
            {row.original.note && <InfoTip label={`About the pay of ${row.original.name}`} tone="warning">{row.original.note}</InfoTip>}
            <span className={row.original.netMinor < 0 ? "money font-semibold text-danger" : "money font-semibold"}>{row.original.status === "no_salary" ? "—" : formatMoney(row.original.netMinor, currency, minorUnit)}</span>
          </span>
        ),
      },
      money("last", "Last month", (row) => row.lastNetMinor, { defaultHidden: true }),
      money("toPay", "To pay", (row) => row.toPayMinor, { defaultHidden: true }),
      {
        accessorKey: "status", header: "Status",
        cell: ({ row }: any) => <StatusBadge status={row.original.status} />,
      },
    ];
  }, [base, canAct, canEdit, currency, minorUnit, month.items, open]);

  const { pagination, paginationInfo } = buildPagination(rows.length);
  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "payroll-month", businessId, serverSnapshot, columns });
  const table = useTable({
    features: clientListTableFeatures, data: rows, columns, getRowId: (row: Row) => row.id, enableRowSelection: true, onRowSelectionChange: setRowSelection,
    state: { sorting, pagination, columnVisibility, columnOrder, rowSelection }, onSortingChange,
  });

  const decimal = (minor: number) => minorToDecimalString(minor, currency);
  const csv: CsvColumn<Row>[] = [
    { header: "Employee ID", accessorFn: (row) => row.code ?? "" }, { header: "Employee", accessorKey: "name" }, { header: "Department", accessorFn: (row) => row.department ?? "" }, { header: "Designation", accessorFn: (row) => row.designation ?? "" },
    { header: "Paid by", accessorFn: (row) => PAY_METHOD_LABELS[row.payMethod] }, { header: "Payslip", accessorFn: (row) => row.payslip?.number ?? "" },
    { header: "Salary", accessorFn: (row) => decimal(row.salaryMinor) },
    ...month.items.map((item): CsvColumn<Row> => ({ header: item.name, accessorFn: (row) => decimal(row.items[item.id] ?? 0) })),
    { header: "Additions", accessorFn: (row) => decimal(row.additionsMinor) }, { header: "Deductions", accessorFn: (row) => decimal(row.deductionsMinor) }, { header: "Of which advances", accessorFn: (row) => decimal(row.advancesMinor) },
    { header: "Net pay", accessorFn: (row) => decimal(row.netMinor) }, { header: "To pay", accessorFn: (row) => decimal(row.toPayMinor) }, { header: "Status", accessorFn: (row) => statusLabel(row.status) },
  ];

  // What is on the list is what the buttons do: a filter narrows them too.
  // Whoever may post but not create posts the drafts.
  const canPost = (row: Row) => isOpen(row) && (canCreate || row.status === "draft");
  // Deductions above the pay hold up nobody else: that row waits, and the window names it.
  const [openRows, minusRows] = [rows.filter((row) => canPost(row) && row.netMinor >= 0), rows.filter((row) => canPost(row) && row.netMinor < 0)];
  const unpaid = rows.filter((row) => row.toPayMinor > 0 && !isLeftOut(row));
  const selected = rows.filter((row) => rowSelection[row.id]);
  const [selectedOpen, selectedUnpaid] = [selected.filter(canPost), selected.filter((row) => row.toPayMinor > 0)];
  const canType = (list: Row[]) => list.filter((row) => !row.payslip);
  const people = (list: Row[]) => new Set(list.map((row) => row.employeeId)).size;
  const sum = (of: (row: Row) => number) => rows.reduce((total, row) => total + of(row), 0);
  const dueOn = wagesDueOn(month.period);
  const close = () => setDialog(null);
  const done = () => { setDialog(null); setRowSelection({}); router.refresh(); };
  const filterLabel = status === CHANGED ? "Changed since last month" : status === TO_CHECK ? "To check" : statusLabel(status);
  // The panel steps through the rows as the list shows them.
  const order = table.getSortedRowModel().rows.filter((row: any) => !row.original.isExtra).map((row: any) => row.original.employeeId as string);
  const openMonth = (period: string) => startTransition(() => router.push(monthHref(base, period || "all", { ...state, status: period || !["not_made", "no_salary", CHANGED, TO_CHECK].includes(state.status) ? state.status : "" })));
  // Closing the panel goes back to the row it was opened from, again once saved amounts have drawn the rows anew.
  const returnTo = useRef<string | null>(null);
  const focusRow = () => document.querySelector<HTMLElement>(`[data-month-row="${returnTo.current}"]`)?.focus();
  const closePanel = () => { returnTo.current = openId; setOpenId(null); requestAnimationFrame(focusRow); };
  useEffect(() => { if (returnTo.current && document.activeElement === document.body) focusRow(); }, [month]);

  return (
    <>
      <PayslipsHeader businessId={businessId} month={month.period}>
        {canType(rows).length > 0 && (openRows.length + minusRows.length > 0 || !rows.some((row) => row.payslip)) && <Button permission="create" variant="secondary" onClick={() => setDialog({ kind: "enter", rows: canType(rows) })}><PencilLine className="size-4" /> Enter amounts</Button>}
        {unpaid.length > 0 && <Button permission={["create", "post"]} variant={openRows.length ? "secondary" : "primary"} onClick={() => setDialog({ kind: "pay", rows: unpaid, leftOut: rows.filter(isLeftOut) })}><Banknote className="size-4" /> Pay ({unpaid.length})</Button>}
        {openRows.length > 0 && <Button permission="post" onClick={() => setDialog({ kind: "post", rows: openRows, leftOut: minusRows })}><CheckCircle2 className="size-4" /> Post payslips ({openRows.length})</Button>}
      </PayslipsHeader>
      <ListToolbar>
        <SearchInput value={query} onChange={(value) => setFilter("q", value)} placeholder="Search employees…" ariaLabel="Search employees" />
        <MonthInput ariaLabel="Month" className="w-44" allLabel="All months" value={month.period} onValueChange={openMonth} />
        <StatusFilterSelect value={status} onChange={(value) => setFilter("status", value)} options={[
          { value: "", label: "All statuses" }, ...STATUSES.filter((value) => all.some((row) => row.status === value)).map((value) => ({ value, label: statusLabel(value) })),
          { value: CHANGED, label: "Changed since last month" }, { value: TO_CHECK, label: "To check" },
        ]} />
        {departments.length > 0 && <ToolbarSelect value={departmentId} onChange={(value) => setFilter("departmentId", value)} ariaLabel="Filter by department" options={[{ value: "", label: "All departments" }, ...departments]} />}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ExportCsvButton size="sm" filename={`payslips-${month.period}.csv`} data={rows} columns={csv} />
          {dropdown}
        </div>
      </ListToolbar>
      {(query || status || departmentId) && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {status && <FilterChip onRemove={() => setFilter("status", "")}>Status: {filterLabel}</FilterChip>}
          {departmentId && <FilterChip onRemove={() => setFilter("departmentId", "")}>Department: {departments.find((option) => option.value === departmentId)?.label ?? "—"}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}
      {all.length ? (
        <ListTableCard>
          <DataTable table={table} density={density} framed={false} minWidth="min-w-table-lg" noResultsMessage="No employees match" onClearFilters={resetFilters} onRowClick={open} />
          {rows.length > 0 && (
            <TableTotalsBar count={people(rows)} itemLabel="employees" metrics={[
              { label: "Net pay", value: formatMoney(sum((row) => row.netMinor), currency, minorUnit), tone: "primary" },
              { label: "To pay", value: formatMoney(sum((row) => row.toPayMinor), currency, minorUnit), tone: sum((row) => row.toPayMinor) ? "danger" : "default" },
              // Wages are due on the first of the next month; once everyone is paid it says nothing.
              ...(openRows.length || minusRows.length || unpaid.length ? [{ label: "Due by", value: formatDate(dueOn), tone: today > dueOn ? "danger" as const : "default" as const }] : []),
            ]} />
          )}
          <ClientListPagination info={paginationInfo} onPageChange={setPage} onPageSizeChange={setPageSize} />
        </ListTableCard>
      ) : <EmptyState title={`No employees in ${periodLabel(month.period)}`} action={<Button permission="create" asChild><DetourLink href={`${base}/employees/new`}><Plus className="size-4" /> New employee</DetourLink></Button>} />}

      <BatchActionBar selectedCount={selected.length} totalCount={rows.length} onClearSelection={() => setRowSelection({})} onSelectAll={() => setRowSelection(Object.fromEntries(rows.map((row) => [row.id, true])))}>
        {canType(selected).length > 0 && <Button permission="create" variant="secondary" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => setDialog({ kind: "enter", rows: canType(selected) })}><PencilLine className="size-3.5" /> Enter amounts</Button>}
        {selectedOpen.length > 0 && <Button permission="post" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => setDialog({ kind: "post", rows: selectedOpen })}><CheckCircle2 className="size-3.5" /> Post ({selectedOpen.length})</Button>}
        {selectedUnpaid.length > 0 && <Button permission={["create", "post"]} size="sm" className="h-8 gap-1.5 text-xs" onClick={() => setDialog({ kind: "pay", rows: selectedUnpaid })}><Banknote className="size-3.5" /> Pay ({selectedUnpaid.length})</Button>}
      </BatchActionBar>

      {openId && <MonthPaySheet key={openId} businessId={businessId} employeeId={openId} period={month.period} currency={currency} minorUnit={minorUnit} order={order} onOpen={setOpenId} onClose={closePanel} />}
      {dialog?.kind === "enter" && <EnterAmountsDialog businessId={businessId} period={month.period} items={month.items} rows={dialog.rows} minorUnit={minorUnit} currency={currency} onClose={close} onDone={done} />}
      {dialog?.kind === "post" && <PostMonthDialog businessId={businessId} period={month.period} date={month.date} lockDate={month.lockDate} rows={dialog.rows} leftOut={dialog.leftOut ?? []} withoutSalary={rows.filter((row) => row.status === "no_salary").map((row) => row.name)} currency={currency} minorUnit={minorUnit} setsGratuityAside={setsGratuityAside} onClose={close} onDone={done} />}
      {dialog?.kind === "pay" && <PaySalariesDialog businessId={businessId} period={month.period} rows={dialog.rows} currency={currency} minorUnit={minorUnit} today={today} lockDate={month.lockDate} bankAccounts={bankAccounts} usualAccounts={usualAccounts} approvalLimit={approvalLimit} unpaidInMonth={all.filter((row) => row.toPayMinor > 0)} leftOut={dialog.leftOut ?? []} onClose={close} onDone={done} />}
    </>
  );
}
