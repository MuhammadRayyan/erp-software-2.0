"use client";

import { useMemo } from "react";
import Link from "@/components/ui/link";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { countLabel, formatMoney, minorToDecimalString } from "@/core/format";
import type { DocumentListPage } from "@/modules/documents/lists/document-list-query";
import type { AdvanceListRow, EmployeePaymentListRow, SalaryPaymentListRow } from "../payroll-list-sources";
import { periodLabel } from "../payroll-periods";
import { PayrollMoneyTable } from "./payroll-money-table";

type ListProps<Row> = { businessId: string; currency: string; list: DocumentListPage<Row>; serverSnapshot?: ColumnVisibility; employeeId?: string };

const moneyColumn = (key: string, header: string, currency: string, { empty = "—", defaultHidden = false } = {}) => ({
  accessorKey: key, header, meta: { numeric: true, defaultHidden },
  cell: ({ row }: any) => (row.original[key] ? <span className="money">{formatMoney(row.original[key], currency)}</span> : <span className="text-muted-foreground">{empty}</span>),
});

export function AdvanceList(props: ListProps<AdvanceListRow>) {
  const { businessId, currency, employeeId } = props;
  const columns = useMemo(() => [
    ...(employeeId ? [] : [{ accessorKey: "employeeName", header: "Employee", meta: { name: true }, cell: ({ row }: any) => <Link href={`/b/${businessId}/payroll/employees/${row.original.employeeId}`} className="hover:text-primary hover:underline">{row.original.employeeName}</Link> }]),
    { accessorKey: "account", header: "Paid from", meta: { className: "text-muted-foreground", defaultHidden: true }, cell: ({ row }: any) => row.original.account ?? "Given earlier" },
    moneyColumn("amountMinor", "Amount", currency),
    moneyColumn("monthlyMinor", "Deducted each month", currency, { empty: "All at once", defaultHidden: true }),
    moneyColumn("recoveredMinor", "Repaid", currency, { defaultHidden: true }),
    moneyColumn("balanceMinor", "Left", currency),
  ], [businessId, currency, employeeId]);
  return (
    <PayrollMoneyTable
      {...props} kind="employee-advance" storageKey={employeeId ? "employee-advances" : "payroll-advances"} noun="advances" path="advances" statuses={["draft", "open", "settled", "void"]} columns={columns}
      csv={[
        { header: "Employee", accessorKey: "employeeName" },
        { header: "Paid from", accessorFn: (row) => row.account ?? "Given earlier" },
        { header: "Amount", accessorFn: (row) => minorToDecimalString(row.amountMinor, currency) },
        { header: "Deducted each month", accessorFn: (row) => (row.monthlyMinor ? minorToDecimalString(row.monthlyMinor, currency) : "") },
        { header: "Repaid", accessorFn: (row) => minorToDecimalString(row.recoveredMinor, currency) },
        { header: "Left", accessorFn: (row) => minorToDecimalString(row.balanceMinor, currency) },
      ]}
      metrics={[{ label: "Given", key: "amount", tone: "primary" }, { label: "Left", key: "balance", tone: "danger" }]}
    />
  );
}

const months = (row: SalaryPaymentListRow) => row.periods.split(",").sort().map(periodLabel).join(", ");

export function SalaryPaymentList(props: ListProps<SalaryPaymentListRow>) {
  const { currency } = props;
  const columns = useMemo(() => [
    { accessorKey: "employeeCount", header: "Employees", meta: { name: true }, cell: ({ row }: any) => row.original.employeeName ?? countLabel(row.original.employeeCount, "employee") },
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

/** What one employee was paid, on their page. */
export function EmployeePaymentList(props: ListProps<EmployeePaymentListRow> & { employeeId: string }) {
  const { businessId, currency } = props;
  const columns = useMemo(() => [
    { accessorKey: "period", header: "Month", cell: ({ row }: any) => <Link href={`/b/${businessId}/payroll/payslips/${row.original.payslipId}`} className="hover:text-primary hover:underline">{periodLabel(row.original.period)}</Link> },
    { accessorKey: "payslipNumber", header: "Payslip", meta: { className: "tabular text-muted-foreground", defaultHidden: true } },
    { accessorKey: "account", header: "Paid from", meta: { className: "text-muted-foreground" } },
    { accessorKey: "reference", header: "Reference", meta: { className: "text-muted-foreground", defaultHidden: true }, cell: ({ row }: any) => row.original.reference || "—" },
    moneyColumn("amountMinor", "Amount", currency),
  ], [businessId, currency]);
  return (
    <PayrollMoneyTable
      {...props} kind="employee-payment" storageKey="employee-payments" noun="payments" path="payments" statuses={["draft", "posted", "void"]} columns={columns} openId={(row) => row.paymentId}
      csv={[
        { header: "Month", accessorKey: "period" },
        { header: "Payslip", accessorKey: "payslipNumber" },
        { header: "Paid from", accessorKey: "account" },
        { header: "Reference", accessorFn: (row) => row.reference ?? "" },
        { header: "Amount", accessorFn: (row) => minorToDecimalString(row.amountMinor, currency) },
      ]}
      metrics={[{ label: "Paid", key: "amount", tone: "primary" }]}
    />
  );
}
