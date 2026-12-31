"use client";

import { useOnlyOwnCurrency, useOtherCurrencies } from "@/components/other-currencies-provider";
import { otherMoneyName } from "@/modules/documents/record-names";
import { shownNumber } from "@/lib/document-name";
import { useMemo, useState, type ReactNode } from "react";
import { useTable, type RowSelectionState } from "@tanstack/react-table";
import { BatchDocumentActions } from "@/components/batch/batch-document-actions";
import { selectionColumn } from "@/components/batch/selection-column";
import { useColumns } from "@/components/columns-dropdown";
import { MONEY_KINDS, MONEY_LISTS, moneyKindLabel, type MoneyListName } from "@/components/documents/settlement-document-config";
import { DocumentRowMenu, DocumentRowMenus } from "@/components/documents/use-document-steps";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ClientListPagination } from "@/components/list-pagination";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { useActionPermission, useStatusOptions } from "@/components/permissions-provider";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import { TableTotalsBar, renderMultiCurrencyString } from "@/components/table-totals-bar";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import Link from "@/components/ui/link";
import { serverListTableFeatures } from "@/components/ui/table-features";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useTableDensity } from "@/components/use-table-density";
import { formatDate, formatMoney, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { customFieldColumns } from "@/modules/custom-fields/custom-field-display";
import { exportDocumentListAction } from "@/modules/documents/lists/document-list-actions";
import type { DocumentListPage } from "@/modules/documents/lists/document-list-query";
import type { MoneyDocumentRow } from "@/modules/documents/lists/document-list-sources";
import type { StepName } from "@/modules/documents/document-steps";
import { batchMoneyDocumentsAction } from "./money-list-actions";
import { totalIn } from "@/modules/documents/document-words";

type Cell = { row: { original: MoneyDocumentRow } };
const STATUSES = ["posted", "pending_approval", "draft", "void"].map((value) => ({ value, label: statusLabel(value) }));
const kindLabel = (list: MoneyListName) => (row: MoneyDocumentRow) => moneyKindLabel(list, MONEY_KINDS.find((kind) => kind.value === row.kind)!);
const pluralOf = (list: MoneyListName, kind: (typeof MONEY_KINDS)[number]) => (kind.value === "other" ? (list === "payments" ? "Expenses" : MONEY_LISTS[list].other) : kind.plural);

/** Whose money it is, or what it was for. */
const leadOf = (row: MoneyDocumentRow) => (row.kind === "other" ? otherMoneyName({ type: "", description: row.description, contactName: row.partyName }) : row.partyName ?? "");

/** What each kind of row is, for its menu (`document-steps.ts`). */
const ROW_KINDS = {
  receipts: { customer: "sales-receipt", supplier: "supplier-refund", other: "money-in" },
  payments: { customer: "customer-refund", supplier: "supplier-payment", other: "money-out" },
} as const;

/** Most void ones were voided the old way and can't be deleted: their page knows and says so. */
const withoutOf = (row: MoneyDocumentRow): readonly StepName[] => (row.status === "void" ? ["delete"] : []);

/** The menus of a list with rows of several kinds: one inside the other. */
function MoneyRowMenus({ list, businessId, children }: { list: MoneyListName; businessId: string; children: ReactNode }) {
  return MONEY_KINDS.reduce((inside, { value }) => (
    <DocumentRowMenus<MoneyDocumentRow> businessId={businessId} kind={ROW_KINDS[list][value]} only={(row) => row.kind === value} without={withoutOf}>{inside}</DocumentRowMenus>
  ), children);
}

/** The Receipts and Payments lists: money of customers, suppliers and others, each with its own page behind it. */
export function MoneyDocumentTable({ list, businessId, baseCurrency, page, serverSnapshot }: {
  list: MoneyListName;
  businessId: string;
  baseCurrency: string;
  page: DocumentListPage<MoneyDocumentRow>;
  serverSnapshot?: ColumnVisibility;
}) {
  const config = MONEY_LISTS[list];
  const kindOf = useMemo(() => kindLabel(list), [list]);
  const { density } = useTableDensity();
  const statusOptions = useStatusOptions(STATUSES);
  const canView = { sales: useActionPermission("view", "sales"), purchases: useActionPermission("view", "purchases"), banking: useActionPermission("view", list === "payments" ? "expenses" : "banking") };
  const kinds = MONEY_KINDS.filter((kind) => canView[kind.module]);
  const { state, query, status, type, fromDate, toDate, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters } = useUrlListState({ server: true });
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const { rows, total } = page;
  // In one currency the amount in the base currency only repeats the amount.
  const foreign = [...rows, ...page.currencies].some((entry) => entry.currencyCode !== baseCurrency);

  const otherCurrencies = useOtherCurrencies();
  const columns: any[] = useMemo(() => {
    const href = (row: MoneyDocumentRow) => `/b/${businessId}${config.pages[row.kind]}/${row.id}`;
    return [
      selectionColumn<MoneyDocumentRow>((row) => `${leadOf(row)} ${shownNumber(row.number)}`),
      {
        id: config.ids.party,
        accessorKey: "partyName",
        header: config.partyHeader,
        enableHiding: false,
        meta: { name: true },
        // Other money is called by what it was for, with the name behind it.
        cell: ({ row: { original: row } }: Cell) => (
          <>
            <Link href={href(row)} className="font-medium text-primary hover:underline">{leadOf(row)}</Link>
            {row.kind === "other" && row.partyName && row.partyName !== leadOf(row) && <span className="text-muted-foreground"> · {row.partyName}</span>}
          </>
        ),
      },
      { id: "kind", accessorFn: kindOf, header: "Type", meta: { defaultHidden: true } },
      { accessorKey: "date", header: "Date", cell: ({ row: { original: row } }: Cell) => formatDate(row.date) },
      { id: "bank_account_name", accessorKey: "bankAccountName", header: config.accountHeader },
      { accessorKey: "reference", header: "Reference", cell: ({ row: { original: row } }: Cell) => <span className="text-muted-foreground">{row.reference || "—"}</span> },
      {
        id: config.ids.number,
        accessorKey: "number",
        header: "No.",
        meta: { label: `${config.numberHeader} no.`, className: "tabular text-muted-foreground" },
        cell: ({ row: { original: row } }: Cell) => shownNumber(row.number),
      },
      {
        id: "amount_minor",
        accessorKey: "amountMinor",
        header: "Amount",
        meta: { numeric: true },
        cell: ({ row: { original: row } }: Cell) => <span className="money">{formatMoney(row.amountMinor, row.currencyCode, row.currencyMinorUnit)}</span>,
      },
      ...(foreign || otherCurrencies ? [{
        id: "base_amount_minor",
        accessorKey: "baseMinor",
        header: `In ${baseCurrency}`,
        meta: { numeric: true, defaultHidden: !foreign },
        cell: ({ row: { original: row } }: Cell) => <span className="money">{formatMoney(row.baseMinor, baseCurrency)}</span>,
      }] : []),
      { id: "document_status", accessorKey: "status", header: "Status", cell: ({ row: { original: row } }: Cell) => <StatusBadge status={row.status} /> },
      ...customFieldColumns(page.customFields),
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { className: "w-14 text-right" },
        cell: ({ row: { original: row } }: Cell) => <DocumentRowMenu row={row} />,
      },
    ];
  }, [baseCurrency, businessId, config, foreign, kindOf, otherCurrencies, page.customFields]);

  const onlyOwnCurrency = useOnlyOwnCurrency();
  const csvColumns = useMemo(() => [
    { header: `${config.numberHeader} #`, accessorFn: (row: MoneyDocumentRow) => shownNumber(row.number) },
    { header: config.partyHeader, accessorFn: (row: MoneyDocumentRow) => row.partyName ?? "" },
    { header: "Type", accessorFn: kindOf },
    { header: "Description", accessorFn: (row: MoneyDocumentRow) => row.description ?? "" },
    { header: "Date", accessorKey: "date" },
    { header: config.accountHeader, accessorKey: "bankAccountName" },
    { header: "Reference", accessorFn: (row: MoneyDocumentRow) => row.reference ?? "" },
    { header: "Amount", accessorFn: (row: MoneyDocumentRow) => minorToDecimalString(row.amountMinor, row.currencyCode, row.currencyMinorUnit) },
    { header: "Currency", accessorKey: "currencyCode", omit: onlyOwnCurrency },
    { header: `In ${baseCurrency}`, omit: onlyOwnCurrency, accessorFn: (row: MoneyDocumentRow) => minorToDecimalString(row.baseMinor, baseCurrency) },
    { header: "Status", accessorFn: (row: MoneyDocumentRow) => statusLabel(row.status) },
  ], [baseCurrency, config, kindOf, onlyOwnCurrency]);

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: config.storageKey, businessId, serverSnapshot, columns });
  const table = useTable({
    features: serverListTableFeatures,
    data: rows,
    columns,
    manualSorting: true,
    getRowId: (row: MoneyDocumentRow) => row.id,
    enableRowSelection: true,
    onRowSelectionChange: setRowSelection,
    state: { sorting, columnVisibility, columnOrder, rowSelection },
    onSortingChange,
  });

  const selected = rows.filter((row) => rowSelection[row.id]);
  const runBatch = (command: "deletePosted" | "deleteDraft") => (ids: string[]) =>
    batchMoneyDocumentsAction(businessId, list, command, selected.filter((row) => ids.includes(row.id)).map(({ id, kind }) => ({ id, kind })));
  const hasActiveFilter = Boolean(query || status || type || fromDate || toDate);
  const exportName = `${config.nounPlural}-${getBusinessTodayIso()}.csv`;

  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(value) => setFilter("q", value)} placeholder={`Search ${config.nounPlural}…`} ariaLabel={`Search ${config.nounPlural}`} />
        {kinds.length > 1 && (
          <ToolbarSelect
            value={type}
            onChange={(value) => setFilter("type", value)}
            ariaLabel="Filter by type"
            options={[{ value: "", label: "All types" }, ...kinds.map((kind) => ({ value: kind.value, label: pluralOf(list, kind) }))]}
          />
        )}
        <DateRangeFilter
          fromDate={fromDate}
          toDate={toDate}
          onFromChange={(value) => setFilter("from", value)}
          onToChange={(value) => setFilter("to", value)}
          fromAriaLabel={`${config.numberHeader} date from`}
          toAriaLabel={`${config.numberHeader} date to`}
        />
        <ToolbarSelect
          value={status}
          onChange={(value) => setFilter("status", value)}
          ariaLabel={`Filter ${config.nounPlural}`}
          options={[{ value: "", label: "All statuses" }, ...statusOptions]}
        />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ExportCsvButton
            size="sm"
            filename={exportName}
            data={rows}
            totalCount={total}
            loadAll={() => exportDocumentListAction(businessId, list, state) as Promise<{ rows?: MoneyDocumentRow[]; error?: string }>}
            columns={csvColumns}
          />
          {dropdown}
        </div>
      </ListToolbar>
      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {type && <FilterChip onRemove={() => setFilter("type", "")}>Type: {MONEY_KINDS.filter((kind) => kind.value === type).map((kind) => pluralOf(list, kind))[0] ?? type}</FilterChip>}
          {fromDate && <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip>}
          {status && <FilterChip onRemove={() => setFilter("status", "")}>Status: {statusLabel(status)}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}

      <MoneyRowMenus list={list} businessId={businessId}>
      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-2xl"
          noResultsMessage={`No ${config.nounPlural} match these filters`}
          noResultsSubtext="Try a different number, name, bank account, date range, or status."
          onClearFilters={resetFilters}
          getRowHref={(row: MoneyDocumentRow) => `/b/${businessId}${config.pages[row.kind]}/${row.id}`}
        />
        {total > 0 && (
          <TableTotalsBar
            count={total}
            itemLabel={config.nounPlural}
            metrics={[
              {
                label: "Total amount",
                value: renderMultiCurrencyString(page.currencies.map((entry) => ({ amount: entry.amounts.total, currency: entry.currencyCode, minorUnit: entry.currencyMinorUnit }))),
                tone: "primary",
              },
              ...(foreign ? [{ label: totalIn(baseCurrency), value: formatMoney(page.currencies.reduce((sum, entry) => sum + entry.amounts.base, 0), baseCurrency), tone: "default" as const }] : []),
              ...(page.counts.posted ? [{ label: "Posted", value: String(page.counts.posted), tone: "default" as const }] : []),
            ]}
          />
        )}
        <ClientListPagination info={page} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
      </MoneyRowMenus>
      <BatchDocumentActions
        selected={selected}
        totalCount={rows.length}
        noun={{ one: config.noun, many: config.nounPlural }}
        statusOf={(row) => row.status}
        onClear={() => setRowSelection({})}
        onSelectAll={() => table.toggleAllRowsSelected(true)}
        exportConfig={{ filename: config.nounPlural, columns: csvColumns }}
        voidAction={{
          action: runBatch("deletePosted"),
          deletes: true,
          description: `They leave your books, and the invoices and credits they used are open again. ${config.numberHeader}s in a completed bank reconciliation are skipped. Their history keeps a copy.`,
        }}
        deleteDrafts={runBatch("deleteDraft")}
      />
    </>
  );
}
