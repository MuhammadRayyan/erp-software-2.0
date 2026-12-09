"use client";

import type { ReactNode } from "react";
import { PartyTable, type PartyTableConfig, type PartyTableExtraColumn } from "@/modules/shared/party-table";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import type { CustomFieldColumn } from "@/modules/custom-fields/custom-field-display";
import { batchSetCustomersActiveAction } from "./actions";
import type { DirectoryListSummary } from "./customer-service";

type CustomerRow = { id: string; name: string; email: string | null; phone: string | null; isActive: boolean; };

const CONFIG: PartyTableConfig = {
  noun: "customer",
  plural: "customers",
  setActive: batchSetCustomersActiveAction,
};

const EXTRA_COLUMNS: PartyTableExtraColumn<CustomerRow>[] = [
  { id: "phone", label: "Phone", muted: true, cell: (row) => row.phone || "—", csv: (row) => row.phone ?? "" },
];

export function CustomerTable({
  businessId,
  customers,
  summary,
  customFields,
  customValues,
  serverSnapshot,
  footer,
}: {
  businessId: string;
  customers: CustomerRow[];
  summary: DirectoryListSummary;
  customFields?: CustomFieldColumn[];
  customValues?: Record<string, Record<string, string>>;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
}) {
  return (
    <PartyTable
      businessId={businessId}
      rows={customers}
      config={CONFIG}
      extraColumns={EXTRA_COLUMNS}
      summary={summary}
      customFields={customFields}
      customValues={customValues}
      serverSnapshot={serverSnapshot}
      footer={footer}
    />
  );
}
