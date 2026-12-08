"use client";

import { useMemo, type ReactNode } from "react";
import { PartyTable, type PartyTableConfig, type PartyTableExtraColumn } from "@/modules/shared/party-table";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import type { CustomFieldColumn } from "@/modules/custom-fields/custom-field-display";
import { formatMoney, minorToDecimalString } from "@/core/format";
import { batchSetSuppliersActiveAction } from "./actions";
import type { SupplierListSummary } from "./supplier-service";

type SupplierRow = {
  id: string; name: string; email: string | null; is_active: number;
  total_purchased_minor: number; total_paid_minor: number;
};

type SupplierTableRow = { id: string; name: string; email: string | null; isActive: boolean; outstandingMinor: number };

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
        outstandingMinor: Math.max(0, supplier.total_purchased_minor - supplier.total_paid_minor),
      })),
    [suppliers],
  );

  const extraColumns = useMemo<PartyTableExtraColumn<SupplierTableRow>[]>(
    () => [
      {
        id: "outstanding",
        label: "Outstanding",
        numeric: true,
        cell: (row) => <span className="money">{formatMoney(row.outstandingMinor, currency)}</span>,
        csv: (row) => minorToDecimalString(row.outstandingMinor, currency),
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
          label: "Total Outstanding",
          value: formatMoney(summary.totalOutstandingMinor, currency),
          tone: summary.totalOutstandingMinor > 0 ? "danger" : "default",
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
