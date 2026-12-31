"use client";

import { useMemo, type ReactNode } from "react";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { PartyTable, type PartyTableConfig, type PartyTableExtraColumn } from "@/modules/shared/party-table";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import type { CustomFieldColumn } from "@/modules/custom-fields/custom-field-display";
import { formatMoney, minorToDecimalString } from "@/core/format";
import { batchSetCustomersActiveAction } from "./actions";
import type { PaginatedCustomers } from "./customer-service";

type CustomerRow = { id: string; name: string; email: string | null; phone: string | null; isActive: boolean; balanceMinor: number };

const CONFIG: PartyTableConfig = {
  noun: "customer",
  plural: "customers",
  setActive: batchSetCustomersActiveAction,
};

export function CustomerTable({
  businessId,
  currency,
  customers,
  summary,
  customFields,
  customValues,
  serverSnapshot,
  footer,
}: {
  businessId: string;
  currency: string;
  customers: CustomerRow[];
  summary: PaginatedCustomers["summary"];
  customFields?: CustomFieldColumn[];
  customValues?: Record<string, Record<string, string>>;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
}) {
  const extraColumns = useMemo<PartyTableExtraColumn<CustomerRow>[]>(
    () => [
      { id: "phone", label: "Phone", muted: true, cell: (row) => row.phone || "—", csv: (row) => row.phone ?? "" },
      {
        id: "outstanding",
        label: DOCUMENT_WORDS.owesYou,
        numeric: true,
        cell: (row) => <span className="money">{formatMoney(row.balanceMinor, currency)}</span>,
        csv: (row) => minorToDecimalString(row.balanceMinor, currency),
      },
    ],
    [currency],
  );

  return (
    <PartyTable
      businessId={businessId}
      rows={customers}
      config={CONFIG}
      extraColumns={extraColumns}
      extraMetrics={[{ label: DOCUMENT_WORDS.owesYou, value: formatMoney(summary.totalOwedMinor, currency) }]}
      summary={summary}
      customFields={customFields}
      customValues={customValues}
      serverSnapshot={serverSnapshot}
      footer={footer}
    />
  );
}
