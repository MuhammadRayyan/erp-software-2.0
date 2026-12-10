"use client";

import { useMemo, type ReactNode } from "react";
import Link from "@/components/ui/link";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { SettlementRowActions } from "@/components/documents/settlement-document-actions";
import type { SettlementDocumentConfig } from "@/components/documents/settlement-document-config";
import { formatDate, formatMoney, minorToDecimalString } from "@/core/format";
import type { BatchActionResult } from "./batch";
import { CashDocumentTable } from "./cash-document-table";
import type { CashDocumentListSummary } from "./list-query-helpers";

/** The list row fields receipts and supplier payments share. */
export type SettlementListRowBase = {
  id: string;
  date: string;
  amount_minor: number;
  base_amount_minor: number;
  currency_code: string;
  currency_minor_unit: number;
  reference: string | null;
  document_status: "draft" | "pending_approval" | "posted" | "void";
  bank_account_name: string;
};

const INITIAL_COLUMNS = { bank_account_name: true, reference: true, base_amount_minor: true, document_status: true };
const columnLabelsFor = (baseCurrency: string) => ({ bank_account_name: "Bank / cash", reference: "Reference", base_amount_minor: `In ${baseCurrency}`, document_status: "Status" });

const cap = (value: string) => value[0].toUpperCase() + value.slice(1);

/**
 * The receipts / supplier payments list. The two differ only in labels (from
 * `config`) and in the names of the number and party fields of their rows.
 */
export function SettlementDocumentTable<TRow extends SettlementListRowBase>({
  config,
  businessId,
  baseCurrency,
  rows,
  summary,
  serverSnapshot,
  footer,
  numberKey,
  partyIdKey,
  partyNameKey,
  batchVoid,
  batchDeleteDrafts,
}: {
  config: SettlementDocumentConfig;
  businessId: string;
  baseCurrency: string;
  rows: TRow[];
  summary: CashDocumentListSummary;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
  /** Row field names, kept as column ids so saved column and sort choices apply. */
  numberKey: keyof TRow & string;
  partyIdKey: keyof TRow & string;
  partyNameKey: keyof TRow & string;
  batchVoid: (ids: string[]) => Promise<BatchActionResult>;
  batchDeleteDrafts: (ids: string[]) => Promise<BatchActionResult>;
}) {
  const listHref = `/b/${businessId}${config.basePath}`;
  const Party = cap(config.party);
  const numberOf = (row: TRow) => String(row[numberKey]);

  const columns = useMemo(
    () => [
      {
        accessorKey: numberKey,
        header: config.shortNoun,
        cell: ({ row }: { row: { original: TRow } }) => (
          <Link href={`${listHref}/${row.original.id}`} className="tabular font-medium text-primary hover:underline">
            {String(row.original[numberKey])}
          </Link>
        ),
      },
      { accessorKey: partyNameKey, header: Party },
      { accessorKey: "date", header: "Date", cell: ({ row }: { row: { original: TRow } }) => formatDate(row.original.date) },
      { accessorKey: "bank_account_name", header: "Bank / cash" },
      {
        accessorKey: "reference",
        header: "Reference",
        cell: ({ row }: { row: { original: TRow } }) => <span className="text-muted-foreground">{row.original.reference || "—"}</span>,
      },
      {
        accessorKey: "amount_minor",
        header: "Amount",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: TRow } }) => (
          <span className="money">{formatMoney(row.original.amount_minor, row.original.currency_code, row.original.currency_minor_unit)}</span>
        ),
      },
      {
        accessorKey: "base_amount_minor",
        header: `In ${baseCurrency}`,
        meta: { numeric: true },
        cell: ({ row }: { row: { original: TRow } }) => <span className="money">{formatMoney(row.original.base_amount_minor, baseCurrency)}</span>,
      },
      {
        accessorKey: "document_status",
        header: "Status",
        cell: ({ row }: { row: { original: TRow } }) => <StatusBadge status={row.original.document_status} />,
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { className: "w-14 text-right" },
        cell: ({ row }: { row: { original: TRow } }) => (
          <SettlementRowActions
            config={config}
            businessId={businessId}
            documentNumber={String(row.original[numberKey])}
            partyId={String(row.original[partyIdKey])}
          />
        ),
      },
    ],
    [Party, baseCurrency, businessId, config, listHref, numberKey, partyIdKey, partyNameKey],
  );

  return (
    <CashDocumentTable
      businessId={businessId}
      baseCurrency={baseCurrency}
      rows={rows}
      columns={columns}
      summary={summary}
      storageKey={config.storageKey}
      initialColumnVisibility={INITIAL_COLUMNS}
      columnLabels={columnLabelsFor(baseCurrency)}
      serverSnapshot={serverSnapshot}
      searchPlaceholder={`Search ${config.longNounPlural}…`}
      searchAriaLabel={`Search ${config.longNounPlural}`}
      filterAriaLabel={`Filter ${config.longNounPlural}`}
      fromAriaLabel={`${config.shortNoun} date from`}
      toAriaLabel={`${config.shortNoun} date to`}
      itemLabel={config.nounPlural}
      noResultsMessage={`No ${config.longNounPlural} match these filters`}
      noResultsSubtext={`Try a different ${config.noun} number, ${config.party}, bank account, date range, or status.`}
      minWidth={config.minWidth}
      getRowHref={(row) => `${listHref}/${row.id}`}
      exportConfig={{
        filename: config.exportFilename,
        columns: [
          { header: `${config.shortNoun} #`, accessorKey: numberKey },
          { header: Party, accessorKey: partyNameKey },
          { header: "Date", accessorKey: "date" },
          { header: "Bank / cash", accessorKey: "bank_account_name" },
          { header: "Reference", accessorFn: (row) => row.reference ?? "" },
          { header: "Amount", accessorFn: (row) => minorToDecimalString(row.amount_minor, row.currency_code, row.currency_minor_unit) },
          { header: "Currency", accessorKey: "currency_code" },
          { header: `In ${baseCurrency}`, accessorFn: (row) => minorToDecimalString(row.base_amount_minor, baseCurrency) },
          { header: "Status", accessorFn: (row) => statusLabel(row.document_status) },
        ],
      }}
      footer={footer}
      batch={{
        noun: { one: config.noun, many: config.nounPlural },
        statusOf: (row) => row.document_status,
        labelOf: numberOf,
        voidAction: batchVoid,
        voidDescription: `Each posted ${config.noun} is reversed in the ledger and its ${config.settledShort} allocations are released. ${cap(config.nounPlural)} in a completed bank reconciliation are skipped.`,
        deleteDrafts: batchDeleteDrafts,
      }}
    />
  );
}
