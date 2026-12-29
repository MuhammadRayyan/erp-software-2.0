"use client";

import { useSearchParams } from "next/navigation";
import { ExportCsvButton } from "@/components/export-csv-button";
import { getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { exportBankReportAction } from "@/modules/banking/actions";
import type { BankEntry } from "@/modules/banking/bank-entries";
import { entryCsvColumns } from "@/modules/banking/entry-cells";

/** The CSV of the report Bank transactions: every row of its filters, fetched when it is asked for. */
export function BankReportCsvButton({ businessId, rows, total }: { businessId: string; rows: BankEntry[]; total: number }) {
  const query = useSearchParams();
  return (
    <ExportCsvButton<BankEntry>
      filename={`bank-transactions-${getBusinessTodayIso()}.csv`}
      permissionModule="reports"
      data={rows}
      totalCount={total}
      loadAll={() => exportBankReportAction(businessId, Object.fromEntries(query))}
      columns={[{ header: "Account", accessorKey: "bank_account_name" }, { header: "Currency", accessorKey: "currency_code" }, ...entryCsvColumns<BankEntry>((minor, row) => minorToDecimalString(minor, row.currency_code))]}
    />
  );
}
