"use client";

import { useMemo } from "react";
import { useTable } from "@tanstack/react-table";
import { useColumns } from "@/components/columns-dropdown";
import { EmptyState } from "@/components/empty-state";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ClientListPagination, type PaginationInfo } from "@/components/list-pagination";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import Link from "@/components/ui/link";
import { serverListTableFeatures } from "@/components/ui/table-features";
import { useTableDensity } from "@/components/use-table-density";
import { formatDate, formatMoney, minorToDecimalString } from "@/core/format";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { exportStatementLinesAction } from "./actions";
import type { MatchCandidate } from "./matching-types";
import { StatementLineActions } from "./statement-line-actions";

type LineStatus = "unmatched" | "matched" | "created" | "ignored";
type ExportedLine = { transaction_date: string; description: string; reference: string | null; amount_minor: number; match_status: LineStatus; reconciled: number };
export type ImportedLine = ExportedLine & {
  id: string;
  sourceHref: string | null;
  /** Open book entries of the same amount; the first is proposed when it is `near`. */
  candidates: MatchCandidate[];
  matchedRule: { id: string; name: string } | null;
};
export type ImportedLinesPage = PaginationInfo & { rows: ImportedLine[]; moneyInMinor: number; moneyOutMinor: number };

type Cell = { row: { original: ImportedLine } };
const STATUS: Record<LineStatus, { label: string; tone: "warning" | "success" | "neutral" }> = {
  unmatched: { label: "Unmatched", tone: "warning" },
  matched: { label: "Matched", tone: "success" },
  created: { label: "Created", tone: "success" },
  ignored: { label: "Ignored", tone: "neutral" },
};

/** The lines of the imported statements: one page of them, filtered and sorted by the server. */
export function ImportedLinesTable({ businessId, accountId, ledgerAccountId, currency, page }: {
  businessId: string;
  accountId: string;
  ledgerAccountId: string;
  currency: string;
  page: ImportedLinesPage;
}) {
  const { density } = useTableDensity();
  const { state, query, status, fromDate, toDate, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters } = useUrlListState({ server: true });
  const { rows, total } = page;

  const columns: any[] = useMemo(() => [
    { accessorKey: "transaction_date", header: "Date", enableHiding: false, meta: { phone: "detail" }, cell: ({ row: { original: line } }: Cell) => formatDate(line.transaction_date) },
    {
      accessorKey: "description",
      header: "Description",
      enableHiding: false,
      meta: { name: true },
      cell: ({ row: { original: line } }: Cell) => (
        <>
          {line.description}
          {line.reference && line.reference !== line.description && <span className="block truncate text-xs font-normal text-muted-foreground">{line.reference}</span>}
        </>
      ),
    },
    {
      accessorKey: "amount_minor",
      header: "Amount",
      enableHiding: false,
      meta: { numeric: true, className: "font-medium" },
      cell: ({ row: { original: line } }: Cell) => <>{line.amount_minor > 0 ? "+ " : "− "}{formatMoney(Math.abs(line.amount_minor), currency)}</>,
    },
    {
      accessorKey: "match_status",
      header: "Status",
      cell: ({ row: { original: line } }: Cell) => {
        const badge = <Badge tone={STATUS[line.match_status].tone}>{line.reconciled ? "Reconciled" : STATUS[line.match_status].label}</Badge>;
        return line.sourceHref ? <Link href={line.sourceHref} className="hover:underline">{badge}</Link> : badge;
      },
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableSorting: false,
      enableHiding: false,
      meta: { className: "py-2! whitespace-normal", phone: "wide" },
      cell: ({ row: { original: line } }: Cell) => (
        <StatementLineActions businessId={businessId} accountId={accountId} ledgerAccountId={ledgerAccountId} currency={currency} line={line} />
      ),
    },
  ], [accountId, businessId, currency, ledgerAccountId]);

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "bank-account-imported-lines", businessId, columns });
  const table = useTable({
    features: serverListTableFeatures,
    data: rows,
    columns,
    manualSorting: true,
    getRowId: (row: ImportedLine) => row.id,
    state: { sorting, columnVisibility, columnOrder },
    onSortingChange,
  });
  const hasActiveFilter = Boolean(query || status || fromDate || toDate);

  if (!total && !hasActiveFilter) {
    return (
      <EmptyState
        title="No statement lines yet"
        action={<Button permission="create" asChild><Link href={`/b/${businessId}/banking/accounts/${accountId}/import`}>Import statement</Link></Button>}
      />
    );
  }

  return (
    <div className="space-y-3">
      <ListToolbar>
        <SearchInput value={query} onChange={(value) => setFilter("q", value)} placeholder="Search description, reference…" ariaLabel="Search imported statement lines" />
        <DateRangeFilter
          fromDate={fromDate}
          toDate={toDate}
          onFromChange={(value) => setFilter("from", value)}
          onToChange={(value) => setFilter("to", value)}
          fromAriaLabel="Statement date from"
          toAriaLabel="Statement date to"
        />
        <ToolbarSelect
          value={status}
          onChange={(value) => setFilter("status", value)}
          ariaLabel="Filter by match status"
          options={[{ value: "", label: "All statuses" }, ...Object.entries(STATUS).map(([value, { label }]) => ({ value, label }))]}
        />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ExportCsvButton<ExportedLine>
            size="sm"
            filename="bank-statement-lines"
            data={rows}
            totalCount={total}
            loadAll={() => exportStatementLinesAction(businessId, accountId, state)}
            columns={[
              { header: "Date", accessorKey: "transaction_date" },
              { header: "Description", accessorKey: "description" },
              { header: "Reference", accessorFn: (line) => line.reference ?? "" },
              { header: "Direction", accessorFn: (line) => (line.amount_minor > 0 ? "Money in" : "Money out") },
              { header: "Amount", accessorFn: (line) => minorToDecimalString(Math.abs(line.amount_minor), currency) },
              { header: "Status", accessorFn: (line) => STATUS[line.match_status].label },
              { header: "Reconciled", accessorFn: (line) => (line.reconciled ? "Yes" : "No") },
            ]}
          />
          {dropdown}
        </div>
      </ListToolbar>

      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {fromDate && <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip>}
          {status && <FilterChip onRemove={() => setFilter("status", "")}>Status: {STATUS[status as LineStatus]?.label ?? status}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}

      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-lg"
          noResultsMessage="No statement lines match"
          onClearFilters={hasActiveFilter ? resetFilters : undefined}
        />
        {total > 0 && (
          <TableTotalsBar
            count={total}
            itemLabel="lines"
            metrics={[
              { label: "Money in", value: formatMoney(page.moneyInMinor, currency), tone: "success" },
              { label: "Money out", value: formatMoney(page.moneyOutMinor, currency) },
            ]}
          />
        )}
        <ClientListPagination info={page} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </div>
  );
}
