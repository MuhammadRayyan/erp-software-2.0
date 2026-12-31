"use client";

import { payslipName } from "@/modules/documents/record-names";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useDetour } from "@/hooks/use-way-back";
import { useTable, type RowSelectionState } from "@tanstack/react-table";
import { Banknote } from "lucide-react";
import { BatchDocumentActions } from "@/components/batch/batch-document-actions";
import { selectionColumn } from "@/components/batch/selection-column";
import { useColumns } from "@/components/columns-dropdown";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ClientListPagination } from "@/components/list-pagination";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, StatusFilterSelect, ToolbarSelect } from "@/components/list-toolbar";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { Button } from "@/components/ui/button";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import Link from "@/components/ui/link";
import { MonthInput } from "@/components/ui/month-input";
import { serverListTableFeatures } from "@/components/ui/table-features";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useTableDensity } from "@/components/use-table-density";
import { formatDate, formatMoney, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { useUrlListState } from "@/hooks/use-url-list-state";
import type { CsvColumn } from "@/lib/export-csv";
import { exportDocumentListAction } from "@/modules/documents/lists/document-list-actions";
import type { DocumentListPage } from "@/modules/documents/lists/document-list-query";
import { batchDeleteDraftPayslipsAction, batchPostPayslipsAction, batchVoidPayslipsAction } from "../actions/payroll-actions";
import type { PayslipListRow } from "../payroll-list-sources";
import { periodLabel } from "../payroll-periods";

/** Another month of the payslips page, with the search and filters that both lists have. */
export function monthHref(base: string, month: string, state: { q: string; status: string; departmentId: string }) {
  const kept = Object.entries({ q: state.q, status: state.status, departmentId: state.departmentId }).filter(([, value]) => value);
  return `${base}/payslips?${new URLSearchParams([["month", month], ...kept])}`;
}

const NOUN = { one: "payslip", many: "payslips" };
const STATUSES = ["draft", "unpaid", "partially_paid", "paid", "void"];

/** Every payslip; with `employeeId`, those of one employee, on their page. */
export function PayslipTable({ businessId, currency, list, serverSnapshot, employeeId }: {
  businessId: string;
  currency: string;
  list: DocumentListPage<PayslipListRow>;
  serverSnapshot?: ColumnVisibility;
  employeeId?: string;
}) {
  const router = useRouter();
  const detour = useDetour();
  const { density } = useTableDensity();
  const { state, query, status, type: period, departmentId, fromDate, toDate, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters } = useUrlListState({ server: true });
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const base = `/b/${businessId}/payroll`;

  const columns: any[] = useMemo(() => {
    const money = (key: keyof PayslipListRow, header: string, sign = "") => ({
      accessorKey: key, header, meta: { numeric: true },
      cell: ({ row }: any) => (row.original[key] ? <span className="money">{sign}{formatMoney(row.original[key], currency)}</span> : <span className="text-muted-foreground">—</span>),
    });
    const open = (row: PayslipListRow, text: string) => <Link href={`${base}/payslips/${row.id}`} className="font-medium text-primary hover:underline">{text}</Link>;
    return [
      selectionColumn<PayslipListRow>((row) => payslipName(row.employeeName, row.period)),
      ...(employeeId ? [] : [{ accessorKey: "employeeName", header: "Employee", meta: { name: true }, enableHiding: false, cell: ({ row }: any) => open(row.original, row.original.employeeName) }]),
      { accessorKey: "period", header: "Month", meta: { name: Boolean(employeeId) }, enableHiding: !employeeId, cell: ({ row }: any) => (employeeId ? open(row.original, periodLabel(row.original.period)) : periodLabel(row.original.period)) },
      { accessorKey: "date", header: "Date", cell: ({ row }: any) => formatDate(row.original.date) },
      { accessorKey: "number", header: "Payslip", meta: { className: "tabular text-muted-foreground", defaultHidden: true } },
      money("grossMinor", "Gross"),
      money("deductionsMinor", "Deductions", "-"),
      money("netMinor", "Net pay"),
      money("balanceMinor", "To pay"),
      { accessorKey: "status", header: "Status", cell: ({ row }: any) => <StatusBadge status={row.original.status} /> },
    ];
  }, [base, currency, employeeId]);
  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: employeeId ? "employee-payslips" : "payroll-payslips", businessId, serverSnapshot, columns });
  const table = useTable({
    features: serverListTableFeatures,
    data: list.rows,
    columns,
    manualSorting: true,
    getRowId: (row: PayslipListRow) => row.id,
    enableRowSelection: true,
    onRowSelectionChange: setRowSelection,
    state: { sorting, columnVisibility, columnOrder, rowSelection },
    onSortingChange,
  });
  const selected = list.rows.filter((row) => rowSelection[row.id]);
  const unpaid = selected.filter((row) => row.balanceMinor > 0);
  const totals = list.currencies[0]?.amounts;
  const csv: CsvColumn<PayslipListRow>[] = [
    { header: "Payslip", accessorKey: "number" },
    { header: "Month", accessorKey: "period" },
    { header: "Date", accessorKey: "date" },
    { header: "Employee ID", accessorFn: (row) => row.employeeCode ?? "" },
    { header: "Employee", accessorKey: "employeeName" },
    { header: "Gross", accessorFn: (row) => minorToDecimalString(row.grossMinor, currency) },
    { header: "Deductions", accessorFn: (row) => minorToDecimalString(row.deductionsMinor, currency) },
    { header: "Net pay", accessorFn: (row) => minorToDecimalString(row.netMinor, currency) },
    { header: "To pay", accessorFn: (row) => minorToDecimalString(row.balanceMinor, currency) },
    { header: "Status", accessorFn: (row) => statusLabel(row.status) },
  ];

  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(value) => setFilter("q", value)} placeholder="Search payslips…" ariaLabel="Search payslips" />
        {/* On the payslips page a month is a page of its own, with everyone in it. */}
        {!employeeId ? <MonthInput ariaLabel="Month" className="w-44" allLabel="All months" value="" onValueChange={(month) => { if (month) router.push(monthHref(base, month, state)); }} />
          : <ToolbarSelect value={period} onChange={(value) => setFilter("type", value)} ariaLabel="Filter by month" options={[{ value: "", label: "All months" }, ...list.options.periods.map((option) => ({ value: option.value, label: periodLabel(option.value) }))]} />}
        <StatusFilterSelect value={status} onChange={(value) => setFilter("status", value)} options={[{ value: "", label: "All statuses" }, ...STATUSES.map((value) => ({ value, label: statusLabel(value) }))]} />
        {!employeeId && list.options.departments.length > 0 && <ToolbarSelect value={departmentId} onChange={(value) => setFilter("departmentId", value)} ariaLabel="Filter by department" options={[{ value: "", label: "All departments" }, ...list.options.departments]} />}
        <DateRangeFilter fromDate={fromDate} toDate={toDate} onFromChange={(value) => setFilter("from", value)} onToChange={(value) => setFilter("to", value)} />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ExportCsvButton size="sm" filename={`payslips-${getBusinessTodayIso()}.csv`} data={list.rows} totalCount={list.total} columns={csv}
            loadAll={() => exportDocumentListAction(businessId, "payslip", { ...state, ...(employeeId ? { employeeId } : {}) }) as Promise<{ rows?: PayslipListRow[]; error?: string }>} />
          {dropdown}
        </div>
      </ListToolbar>
      {(query || status || period || departmentId || fromDate || toDate) && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {period && <FilterChip onRemove={() => setFilter("type", "")}>Month: {periodLabel(period)}</FilterChip>}
          {departmentId && <FilterChip onRemove={() => setFilter("departmentId", "")}>Department: {list.options.departments.find((option) => option.value === departmentId)?.label ?? "—"}</FilterChip>}
          {status && <FilterChip onRemove={() => setFilter("status", "")}>Status: {statusLabel(status)}</FilterChip>}
          {fromDate && <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}
      <ListTableCard>
        <DataTable table={table} density={density} framed={false} minWidth="min-w-table-lg" noResultsMessage="No payslips match" onClearFilters={resetFilters} getRowHref={(row: PayslipListRow) => `${base}/payslips/${row.id}`} />
        {list.total > 0 && (
          <TableTotalsBar count={list.total} itemLabel="payslips" metrics={[
            { label: "Net pay", value: formatMoney(totals?.net ?? 0, currency), tone: "primary" },
            { label: "To pay", value: formatMoney(totals?.balance ?? 0, currency), tone: totals?.balance ? "danger" : "default" },
          ]} />
        )}
        <ClientListPagination info={list} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
      <BatchDocumentActions
        selected={selected}
        totalCount={list.rows.length}
        noun={NOUN}
        statusOf={(row) => (row.status === "draft" || row.status === "void" ? row.status : "posted")}
        onClear={() => setRowSelection({})}
        onSelectAll={() => table.toggleAllRowsSelected(true)}
        exportConfig={{ filename: "payslips", columns: csv }}
        post={{ label: "Post", action: (ids) => batchPostPayslipsAction(businessId, ids) }}
        voidAction={{ action: (ids) => batchVoidPayslipsAction(businessId, ids), description: "They leave your books and stay in the list. A payslip on a salary payment stays." }}
        deleteDrafts={(ids) => batchDeleteDraftPayslipsAction(businessId, ids)}
      >
        {unpaid.length > 0 && (
          <Button press permission="create" type="button" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => router.push(detour(`${base}/payments/new?payslips=${unpaid.map((row) => row.id).join(",")}`, "cancel"))}>
            <Banknote className="size-3.5" /> Pay ({unpaid.length})
          </Button>
        )}
      </BatchDocumentActions>
    </>
  );
}
