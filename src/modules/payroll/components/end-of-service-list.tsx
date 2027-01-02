"use client";

import { useMemo } from "react";
import { useTable } from "@tanstack/react-table";
import { useColumns } from "@/components/columns-dropdown";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ClientListPagination } from "@/components/list-pagination";
import { ActiveFiltersRow, FilterChip, ListToolbar, SearchInput, StatusFilterSelect } from "@/components/list-toolbar";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { Badge } from "@/components/ui/badge";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { InfoTip } from "@/components/ui/info-tip";
import Link from "@/components/ui/link";
import { clientListTableFeatures } from "@/components/ui/table-features";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useTableDensity } from "@/components/use-table-density";
import { formatDate, formatMoney, minorToDecimalString } from "@/core/format";
import { useUrlListState } from "@/hooks/use-url-list-state";
import type { CsvColumn } from "@/lib/export-csv";
import { addMinor } from "@/modules/accounting/calculations/money";
import type { EndOfServiceRow, EndOfServiceStatus } from "../services/end-of-service-service";
import { END_OF_SERVICE_STATUS, serviceText } from "./end-of-service-text";

type Cell = { row: { original: EndOfServiceRow } };

// Who has not started yet is not in the list.
const STATUS_FILTER = (Object.keys(END_OF_SERVICE_STATUS) as EndOfServiceStatus[]).filter((value) => value !== "starting").map((value) => ({ value, label: END_OF_SERVICE_STATUS[value].label }));
const dash = <span className="text-muted-foreground">—</span>;
const serviceOf = (row: EndOfServiceRow) => (row.joiningDate && row.servedUntil ? serviceText(row.joiningDate, row.servedUntil) : "");

/** Everybody with what they would get on leaving; the settled ones only when the status filter asks for them. */
export function EndOfServiceList({ businessId, currency, rows: all, serverSnapshot }: { businessId: string; currency: string; rows: EndOfServiceRow[]; serverSnapshot?: ColumnVisibility }) {
  const { density } = useTableDensity();
  const { query, status, category: departmentId, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters, buildPagination } = useUrlListState({ defaultDir: "asc" });
  const departments = useMemo(() => [...new Map(all.flatMap((row) => (row.departmentId && row.department ? [[row.departmentId, row.department] as const] : [])))].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)), [all]);
  const listed = useMemo(() => all.filter((row) => (status ? row.status === status : row.status !== "settled")), [all, status]);
  const rows = useMemo(() => {
    const words = query.trim().toLowerCase();
    return listed.filter((row) => (!departmentId || row.departmentId === departmentId) && (!words || [row.name, row.code, row.department].filter(Boolean).join(" ").toLowerCase().includes(words)));
  }, [listed, query, departmentId]);

  const columns = useMemo(() => {
    const date = (id: "joiningDate" | "leavingDate", header: string, defaultHidden = false) => ({
      id, header, accessorFn: (row: EndOfServiceRow) => row[id] ?? "", meta: { defaultHidden },
      cell: ({ row }: Cell) => (row.original[id] ? formatDate(row.original[id]) : dash),
    });
    const text = (id: "code" | "department", header: string) => ({
      id, header, accessorFn: (row: EndOfServiceRow) => row[id] ?? "", meta: { defaultHidden: true }, cell: ({ row }: Cell) => row.original[id] || dash,
    });
    // -1 keeps "nothing to work out" below a real zero when sorted.
    const money = (id: string, header: string, of: (row: EndOfServiceRow) => number | null) => ({
      id, header, accessorFn: (row: EndOfServiceRow) => of(row) ?? -1, meta: { numeric: true },
      cell: ({ row }: Cell) => { const minor = of(row.original); return minor === null ? dash : <span className="money">{formatMoney(minor, currency)}</span>; },
    });
    return [
      {
        id: "name", header: "Employee", accessorKey: "name", enableHiding: false, meta: { name: true },
        cell: ({ row }: Cell) => <Link href={`/b/${businessId}/payroll/end-of-service/${row.original.id}`} className="font-medium text-primary hover:underline">{row.original.name}</Link>,
      },
      text("code", "Employee ID"),
      text("department", "Department"),
      date("joiningDate", "Joined"),
      date("leavingDate", "Leaving date", true),
      { id: "service", header: "Service", accessorFn: (row: EndOfServiceRow) => row.serviceDays ?? -1, cell: ({ row }: Cell) => serviceOf(row.original) || dash },
      money("basic", "Basic salary", (row) => row.basicSalaryMinor || null),
      money("gratuity", "Gratuity to date", (row) => row.gratuityMinor),
      money("setAside", "Set aside", (row) => row.setAsideMinor),
      {
        id: "status", header: "Status", accessorFn: (row: EndOfServiceRow) => END_OF_SERVICE_STATUS[row.status].label,
        cell: ({ row }: Cell) => (
          <span className="inline-flex items-center gap-1.5">
            <Badge tone={END_OF_SERVICE_STATUS[row.original.status].tone}>{END_OF_SERVICE_STATUS[row.original.status].label}</Badge>
            {row.original.paidTooMuch && <InfoTip label={`About the pay of ${row.original.name}`} tone="warning">{row.original.paidTooMuch}</InfoTip>}
          </span>
        ),
      },
    ];
  }, [businessId, currency]);

  const csv = useMemo<CsvColumn<EndOfServiceRow>[]>(() => [
    { header: "Employee", accessorKey: "name" },
    { header: "Employee ID", accessorFn: (row) => row.code ?? "" },
    { header: "Department", accessorFn: (row) => row.department ?? "" },
    { header: "Joined", accessorFn: (row) => row.joiningDate ?? "" },
    { header: "Leaving date", accessorFn: (row) => row.leavingDate ?? "" },
    { header: "Service", accessorFn: serviceOf },
    { header: "Basic salary", accessorFn: (row) => minorToDecimalString(row.basicSalaryMinor, currency) },
    { header: "Gratuity to date", accessorFn: (row) => (row.gratuityMinor === null ? "" : minorToDecimalString(row.gratuityMinor, currency)) },
    { header: "Set aside", accessorFn: (row) => minorToDecimalString(row.setAsideMinor, currency) },
    { header: "Status", accessorFn: (row) => END_OF_SERVICE_STATUS[row.status].label },
  ], [currency]);

  const { pagination, paginationInfo } = buildPagination(rows.length);
  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "end-of-service", businessId, serverSnapshot, columns });
  const table = useTable({ features: clientListTableFeatures, data: rows, columns, state: { sorting, pagination, columnVisibility, columnOrder }, onSortingChange });
  const filtered = Boolean(query || status || departmentId);

  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(value) => setFilter("q", value)} placeholder="Search employees…" ariaLabel="Search employees" />
        <StatusFilterSelect value={status} onChange={(value) => setFilter("status", value)} options={[{ value: "", label: "Not settled yet" }, ...STATUS_FILTER]} />
        {departments.length > 0 && <StatusFilterSelect value={departmentId} onChange={(value) => setFilter("category", value)} ariaLabel="Filter by department" options={[{ value: "", label: "All departments" }, ...departments]} />}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ExportCsvButton size="sm" filename="end-of-service" data={rows} columns={csv} />
          {dropdown}
        </div>
      </ListToolbar>
      {filtered && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {status && <FilterChip onRemove={() => setFilter("status", "")}>Status: {STATUS_FILTER.find((option) => option.value === status)?.label ?? status}</FilterChip>}
          {departmentId && <FilterChip onRemove={() => setFilter("category", "")}>Department: {departments.find((option) => option.value === departmentId)?.label ?? departmentId}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}
      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-xl"
          getRowHref={(row: EndOfServiceRow) => `/b/${businessId}/payroll/end-of-service/${row.id}`}
          noResultsMessage={filtered ? "No employees match" : "Everybody who left is settled"}
          noResultsSubtext={filtered ? undefined : "Choose Settled in the status filter to see them."}
          onClearFilters={filtered ? resetFilters : undefined}
        />
        {rows.length > 0 && (
          <TableTotalsBar
            count={rows.length}
            itemLabel="employees"
            metrics={[
              { label: "Gratuity to date", value: formatMoney(addMinor(rows.map((row) => row.gratuityMinor ?? 0)), currency) },
              { label: "Set aside", value: formatMoney(addMinor(rows.map((row) => row.setAsideMinor)), currency) },
            ]}
          />
        )}
        <ClientListPagination info={paginationInfo} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </>
  );
}
