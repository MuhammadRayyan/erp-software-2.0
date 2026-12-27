"use client";

import { useMemo } from "react";
import Link from "@/components/ui/link";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { countLabel, formatMoney, minorToDecimalString } from "@/core/format";
import type { DocumentListPage } from "@/modules/documents/lists/document-list-query";
import type { AdvanceListRow, SalaryPaymentListRow } from "../payroll-list-sources";
import { periodLabel } from "../payroll-periods";
import { PayrollMoneyTable } from "./payroll-money-table";

type ListProps<Row> = { businessId: string; currency: string; list: DocumentListPage<Row>; serverSnapshot?: ColumnVisibility };

const moneyColumn = (key: string, header: string, currency: string, empty = "—") => ({
  accessorKey: key, header, meta: { numeric: true },
  cell: ({ row }: any) => (row.original[key] ? <span className="money">{formatMoney(row.original[key], currency)}</span> : <span className="text-muted-foreground">{empty}</span>),
});

export function AdvanceList(props: ListProps<AdvanceListRow>) {
  const { businessId, currency } = props;
  const columns = useMemo(() => [
    { accessorKey: "employeeName", header: "Employee", cell: ({ row }: any) => <Link href={`/b/${businessId}/payroll/employees/${row.original.employeeId}`} className="hover:text-primary hover:underline">{row.original.employeeName}</Link> },
    { accessorKey: "account", header: "Paid from", meta: { className: "text-muted-foreground" }, cell: ({ row }: any) => row.original.account ?? "Given earlier" },
    moneyColumn("amountMinor", "Amount", currency),
    moneyColumn("monthlyMinor", "Each month", currency, "All at once"),
    moneyColumn("recoveredMinor", "Taken back", currency),
    moneyColumn("balanceMinor", "Left", currency),
  ], [businessId, currency]);
  return (
    <PayrollMoneyTable
      {...props} kind="employee-advance" storageKey="payroll-advances" noun="advances" path="advances" statuses={["draft", "open", "settled", "void"]} columns={columns}
      csv={[
        { header: "Employee", accessorKey: "employeeName" },
        { header: "Paid from", accessorFn: (row) => row.account ?? "" },
        { header: "Amount", accessorFn: (row) => minorToDecimalString(row.amountMinor, currency) },
        { header: "Each month", accessorFn: (row) => (row.monthlyMinor ? minorToDecimalString(row.monthlyMinor, currency) : "") },
        { header: "Taken back", accessorFn: (row) => minorToDecimalString(row.recoveredMinor, currency) },
        { header: "Left", accessorFn: (row) => minorToDecimalString(row.balanceMinor, currency) },
      ]}
      metrics={[{ label: "Given", key: "amount", tone: "primary" }, { label: "Left to take back", key: "balance", tone: "danger" }]}
    />
  );
}

const months = (row: SalaryPaymentListRow) => row.periods.split(",").sort().map(periodLabel).join(", ");

export function SalaryPaymentList(props: ListProps<SalaryPaymentListRow>) {
  const { currency } = props;
  const columns = useMemo(() => [
    { accessorKey: "employeeCount", header: "Employees", cell: ({ row }: any) => row.original.employeeName ?? countLabel(row.original.employeeCount, "employee") },
    { accessorKey: "periods", header: "Month", enableSorting: false, cell: ({ row }: any) => months(row.original) },
    { accessorKey: "account", header: "Paid from", meta: { className: "text-muted-foreground" } },
    { accessorKey: "reference", header: "Reference", meta: { className: "text-muted-foreground" }, cell: ({ row }: any) => row.original.reference || "—" },
    moneyColumn("totalMinor", "Amount", currency),
  ], [currency]);
  return (
    <PayrollMoneyTable
      {...props} kind="salary-payment" storageKey="payroll-payments" noun="salary payments" path="payments" statuses={["draft", "posted", "void"]} columns={columns}
      csv={[
        { header: "Employees", accessorFn: (row) => row.employeeName ?? String(row.employeeCount) },
        { header: "Month", accessorFn: (row) => row.periods },
        { header: "Paid from", accessorKey: "account" },
        { header: "Reference", accessorFn: (row) => row.reference ?? "" },
        { header: "Amount", accessorFn: (row) => minorToDecimalString(row.totalMinor, currency) },
      ]}
      metrics={[{ label: "Paid", key: "total", tone: "primary" }]}
    />
  );
}
