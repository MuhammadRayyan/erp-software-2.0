"use client";

import { useMemo, type ReactNode } from "react";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatDate, formatMoney, minorToDecimalString } from "@/core/format";
import { cn } from "@/lib/cn";
import type { CustomFieldColumn } from "@/modules/custom-fields/custom-field-display";
import { PartyTable, type PartyTableConfig, type PartyTableExtraColumn } from "@/modules/shared/party-table";
import { setEmployeesActiveAction } from "../actions/payroll-actions";
import { PAY_METHOD_LABELS } from "../payroll-input";
import type { EmployeeListRow, EmployeeListSummary } from "../services/employee-service";

const CONFIG: PartyTableConfig = {
  noun: "employee",
  plural: "employees",
  path: "payroll/employees",
  internal: true,
  extraStatuses: [{ value: "expiring", label: "Documents expiring" }],
  setActive: setEmployeesActiveAction,
};

export function EmployeeTable({ businessId, currency, today, expiringBefore, employees, summary, departments, customFields, customValues, serverSnapshot, footer }: {
  businessId: string;
  currency: string;
  today: string;
  /** Documents expiring up to this date are marked. */
  expiringBefore: string;
  employees: EmployeeListRow[];
  summary: EmployeeListSummary;
  departments: { value: string; label: string }[];
  customFields?: CustomFieldColumn[];
  customValues?: Record<string, Record<string, string>>;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
}) {
  const columns = useMemo<PartyTableExtraColumn<EmployeeListRow>[]>(() => {
    const money = (id: string, label: string, of: (row: EmployeeListRow) => number): PartyTableExtraColumn<EmployeeListRow> => ({
      id, label, numeric: true,
      cell: (row) => (of(row) ? <span className="money">{formatMoney(of(row), currency)}</span> : <span className="text-muted-foreground">—</span>),
      csv: (row) => minorToDecimalString(of(row), currency),
    });
    const plain = (id: string, label: string, of: (row: EmployeeListRow) => string | null): PartyTableExtraColumn<EmployeeListRow> => ({ id, label, muted: true, cell: (row) => of(row) || "—", csv: (row) => of(row) ?? "" });
    return [
      { id: "code", label: "Employee ID", cell: (row) => <span className="tabular">{row.code || "—"}</span>, csv: (row) => row.code ?? "" },
      plain("designation", "Designation", (row) => row.designation),
      plain("department", "Department", (row) => row.department),
      { ...plain("payMethod", "Paid by", (row) => PAY_METHOD_LABELS[row.payMethod]), defaultHidden: true },
      { ...plain("joiningDate", "Joined", (row) => (row.joiningDate ? formatDate(row.joiningDate) : null)), defaultHidden: true },
      {
        id: "nextExpiry", label: "Next expiry",
        cell: (row) => (row.nextExpiry
          ? <span className={cn(row.nextExpiry < today ? "text-danger" : row.nextExpiry <= expiringBefore ? "text-warning" : "text-muted-foreground")}>{formatDate(row.nextExpiry)}</span>
          : <span className="text-muted-foreground">—</span>),
        csv: (row) => row.nextExpiry ?? "",
      },
      money("salary", "Monthly salary", (row) => row.monthlySalaryMinor),
      money("due", "Salary due", (row) => row.salaryDueMinor),
      money("advances", "Advances", (row) => row.advanceBalanceMinor),
    ];
  }, [currency, expiringBefore, today]);

  return (
    <PartyTable
      businessId={businessId}
      rows={employees}
      config={CONFIG}
      extraColumns={columns}
      extraMetrics={[
        { label: "Monthly salaries", value: formatMoney(summary.monthlySalaryMinor, currency) },
        { label: "Salary due", value: formatMoney(summary.salaryDueMinor, currency), tone: summary.salaryDueMinor > 0 ? "danger" : "default" },
        { label: "Advances", value: formatMoney(summary.advanceBalanceMinor, currency) },
      ]}
      summary={summary}
      customFields={customFields}
      customValues={customValues}
      serverSnapshot={serverSnapshot}
      footer={footer}
      departments={departments}
    />
  );
}
