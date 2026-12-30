"use client";

import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { useMemo, type ReactNode } from "react";
import { PartyTable, type PartyTableConfig, type PartyTableExtraColumn } from "@/modules/shared/party-table";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import type { CustomFieldColumn } from "@/modules/custom-fields/custom-field-display";
import { formatMoney, minorToDecimalString } from "@/core/format";
import { batchSetSuppliersActiveAction } from "./actions";
import type { SupplierListSummary } from "./supplier-service";

type SupplierRow = {
  id: string; name: string; email: string | null; is_active: number;
  balance_minor: number;
};

type SupplierTableRow = { id: string; name: string; email: string | null; isActive: boolean; owedMinor: number };

const CONFIG: PartyTableConfig = {
  noun: "supplier",
  plural: "suppliers",
  setActive: batchSetSuppliersActiveAction,
};

export function SupplierTable({
  businessId,
  currency,
  suppliers,
  summary,
  customFields,
  customValues,
  serverSnapshot,
  footer,
}: {
  businessId: string;
  currency: string;
  suppliers: SupplierRow[];
  summary: SupplierListSummary;
  customFields?: CustomFieldColumn[];
  customValues?: Record<string, Record<string, string>>;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
}) {
  const rows = useMemo<SupplierTableRow[]>(
    () =>
      suppliers.map((supplier) => ({
        id: supplier.id,
        name: supplier.name,
        email: supplier.email,
        isActive: Boolean(supplier.is_active),
        owedMinor: supplier.balance_minor,
      })),
    [suppliers],
  );

  const extraColumns = useMemo<PartyTableExtraColumn<SupplierTableRow>[]>(
    () => [
      {
        id: "outstanding",
        label: DOCUMENT_WORDS.youOwe,
        numeric: true,
        cell: (row) => <span className="money">{formatMoney(row.owedMinor, currency)}</span>,
        csv: (row) => minorToDecimalString(row.owedMinor, currency),
      },
    ],
    [currency],
  );

  return (
    <PartyTable
      businessId={businessId}
      rows={rows}
      config={CONFIG}
      extraColumns={extraColumns}
      extraMetrics={[
        {
          label: DOCUMENT_WORDS.youOwe,
          value: formatMoney(summary.totalOwedMinor, currency),
          tone: summary.totalOwedMinor > 0 ? "danger" : "default",
        },
      ]}
      summary={summary}
      customFields={customFields}
      customValues={customValues}
      serverSnapshot={serverSnapshot}
      footer={footer}
    />
  );
}
