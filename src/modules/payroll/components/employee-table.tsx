"use client";

import { DetourLink } from "@/components/detour-link";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { HandCoins, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import Link from "@/components/ui/link";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatDate, formatMoney, minorToDecimalString } from "@/core/format";
import { cn } from "@/lib/cn";
import type { CustomFieldColumn } from "@/modules/custom-fields/custom-field-display";
import { PartyTable, type PartyTableConfig, type PartyTableExtraColumn } from "@/modules/shared/party-table";
import { activateEmployeesAction, exportEmployeesAction } from "../actions/payroll-actions";
import { EMPLOYEE_STATUS } from "../employee-status";
import { EMPLOYEE_DOCUMENT_LABELS, EMPLOYEE_DOCUMENT_TYPES, PAY_METHOD_LABELS, type EmployeeDocumentType } from "../payroll-input";
import type { EmployeeListRow, EmployeeListSummary } from "../services/employee-service";
import { LastWorkingDayDialog } from "./last-working-day-dialog";
import { leaveDays } from "./money-text";
import { RaiseSalariesDialog } from "./raise-salaries-dialog";

const CONFIG: PartyTableConfig = {
  noun: "employee",
  plural: "employees",
  path: "payroll/employees",
  internal: true,
  // Who left is out of the list until asked for.
  statuses: [{ value: "", label: "Active" }, { value: "left", label: "Left" }, { value: "inactive", label: "Inactive" }, { value: "all", label: "All statuses" }, { value: "expiring", label: "Documents expiring" }],
  statusOf: (row: EmployeeListRow) => EMPLOYEE_STATUS[row.status],
  setActive: (businessId, ids) => activateEmployeesAction(businessId, ids),
  loadAll: exportEmployeesAction,
};

const documentLabel = (type: EmployeeDocumentType) => (type === "other" ? "Other document" : EMPLOYEE_DOCUMENT_LABELS[type]);

/** Everything known about an employee, most of it offered in the column list only. */
export function employeeColumns({ currency, today, expiringBefore }: { currency: string; today: string; expiringBefore: string }): PartyTableExtraColumn<EmployeeListRow>[] {
  type Column = PartyTableExtraColumn<EmployeeListRow>;
  const none = <span className="text-muted-foreground">—</span>;
  const money = (id: string, label: string, of: (row: EmployeeListRow) => number | null, defaultHidden = false): Column => ({
    id, label, numeric: true, defaultHidden,
    cell: (row) => (of(row) ? <span className="money">{formatMoney(of(row)!, currency)}</span> : none),
    csv: (row) => (of(row) === null ? "" : minorToDecimalString(of(row)!, currency)),
  });
  const text = (id: string, label: string, of: (row: EmployeeListRow) => string | null, defaultHidden = true): Column => ({ id, label, muted: true, defaultHidden, cell: (row) => of(row) || "—", csv: (row) => of(row) ?? "" });
  const day = (id: string, label: string, of: (row: EmployeeListRow) => string | null): Column => ({ id, label, muted: true, defaultHidden: true, cell: (row) => (of(row) ? formatDate(of(row)!) : "—"), csv: (row) => of(row) ?? "" });
  const expiry = (date: string) => <span className={cn("tabular", date < today ? "text-danger" : date <= expiringBefore ? "text-warning" : "text-muted-foreground")}>{formatDate(date)}</span>;
  const document = (type: EmployeeDocumentType): Column => {
    const of = (row: EmployeeListRow) => row.documents.filter((entry) => entry.type === type);
    const list = (values: (string | null)[]) => values.filter(Boolean).join("; ");
    return {
      id: `document-${type}`, label: documentLabel(type), defaultHidden: true,
      cell: (row) => (of(row).length
        ? <span className="flex flex-col">{of(row).map((entry, index) => <span key={index} className="inline-flex gap-2">{entry.number && <span className="tabular">{entry.number}</span>}{entry.expiryDate && expiry(entry.expiryDate)}</span>)}</span>
        : none),
      csv: [
        { header: documentLabel(type), accessorFn: (row) => list(of(row).map((entry) => entry.number)) },
        { header: `${documentLabel(type)} expiry`, accessorFn: (row) => list(of(row).map((entry) => entry.expiryDate)) },
      ],
    };
  };
  return [
    { id: "code", label: "Employee ID", cell: (row) => <span className="tabular">{row.code || "—"}</span>, csv: (row) => row.code ?? "" },
    text("designation", "Designation", (row) => row.designation, false),
    text("department", "Department", (row) => row.department, false),
    text("nationality", "Nationality", (row) => row.nationality),
    day("dateOfBirth", "Date of birth", (row) => row.dateOfBirth),
    text("phone", "Phone", (row) => row.phone),
    text("email", "Email", (row) => row.email),
    text("address", "Address", (row) => row.address),
    day("joiningDate", "Joined", (row) => row.joiningDate),
    day("leavingDate", "Leaving date", (row) => row.leavingDate),
    text("payMethod", "Paid by", (row) => PAY_METHOD_LABELS[row.payMethod]),
    text("iban", "IBAN", (row) => row.iban),
    text("bankRoutingCode", "Bank routing code", (row) => row.bankRoutingCode),
    text("molPersonId", "MOHRE person ID", (row) => row.molPersonId),
    ...EMPLOYEE_DOCUMENT_TYPES.map(document),
    { id: "nextExpiry", label: "Next expiry", defaultHidden: true, cell: (row) => (row.nextExpiry ? expiry(row.nextExpiry) : none), csv: (row) => row.nextExpiry ?? "" },
    money("basic", "Basic salary", (row) => row.basicSalaryMinor, true),
    money("allowances", "Allowances", (row) => row.monthlySalaryMinor - row.basicSalaryMinor, true),
    money("salary", "Monthly salary", (row) => row.monthlySalaryMinor),
    money("due", "Salary due", (row) => row.salaryDueMinor),
    money("advances", "Advances", (row) => row.advanceBalanceMinor, true),
    { ...money("gratuity", "Gratuity to date", (row) => row.gratuityMinor, true), sortable: false },
    { id: "leaveLeft", label: "Annual leave left", numeric: true, defaultHidden: true, sortable: false, cell: (row) => (row.leaveLeftMicros === null ? none : leaveDays(row.leaveLeftMicros)), csv: (row) => (row.leaveLeftMicros === null ? "" : leaveDays(row.leaveLeftMicros)) },
    { id: "annualLeaveDays", label: "Annual leave days a year", numeric: true, defaultHidden: true, cell: (row) => row.annualLeaveDays, csv: (row) => String(row.annualLeaveDays) },
    text("gratuityEligible", "Gets gratuity", (row) => (row.gratuityEligible ? "Yes" : "No")),
    text("notes", "Notes", (row) => row.notes),
  ];
}

export function EmployeeTable({ businessId, currency, minorUnit, today, nextPeriod, expiringBefore, employees, summary, departments, customFields, customValues, serverSnapshot, footer }: {
  businessId: string;
  currency: string;
  minorUnit: number;
  today: string;
  /** The first month nobody has a posted payslip for: when a raise starts, unless another month is chosen. */
  nextPeriod: string;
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
  const [raising, setRaising] = useState<{ employeeIds: string[]; clear: () => void } | null>(null);
  const [leaving, setLeaving] = useState<{ employees: EmployeeListRow[]; clear: () => void } | null>(null);
  const columns = useMemo(() => employeeColumns({ currency, today, expiringBefore }), [currency, expiringBefore, today]);

  const rowMenu = useMemo(() => function RowMenu(row: EmployeeListRow) {
    const base = `/b/${businessId}/payroll`;
    return (
      <>
        <DropdownMenuItem permission="edit" asChild><Link href={`${base}/employees/${row.id}?tab=salary`}><TrendingUp className="size-4 text-muted-foreground" /> Change salary</Link></DropdownMenuItem>
        {row.isActive && <DropdownMenuItem permission="create" asChild><DetourLink back="cancel" href={`${base}/advances/new?employeeId=${row.id}`}><HandCoins className="size-4 text-muted-foreground" /> Give advance</DetourLink></DropdownMenuItem>}
      </>
    );
  }, [businessId]);

  /** The first document that has expired or will soon: which one, and when. */
  const expiringBadge = useCallback((row: EmployeeListRow) => {
    if (!row.isActive || !row.nextExpiry || row.nextExpiry > expiringBefore) return null;
    const document = row.documents.find((entry) => entry.expiryDate === row.nextExpiry)!;
    const isExpired = row.nextExpiry < today;
    return <Badge tone={isExpired ? "danger" : "warning"} className="h-auto min-h-[22px] py-0.5 leading-4 whitespace-normal">{documentLabel(document.type)} {isExpired ? "expired" : "expires"} {formatDate(row.nextExpiry)}</Badge>;
  }, [expiringBefore, today]);
  const askLastDay = useCallback((rows: EmployeeListRow[], clear: () => void) => setLeaving({ employees: rows, clear }), []);

  return (
    <>
    <PartyTable
      businessId={businessId}
      rows={employees}
      config={CONFIG}
      extraColumns={columns}
      extraMetrics={[
        { label: "Monthly salaries", value: formatMoney(summary.monthlySalaryMinor, currency) },
        { label: "Salary due", value: formatMoney(summary.salaryDueMinor, currency), tone: summary.salaryDueMinor > 0 ? "danger" : "default" },
      ]}
      rowMenu={rowMenu}
      nameBadge={expiringBadge}
      onDeactivate={askLastDay}
      batchActions={(selected, clear) => (
        <Button permission="edit" type="button" variant="secondary" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => setRaising({ employeeIds: selected.map((row) => row.id), clear })}><TrendingUp className="size-3.5" /> Raise salaries</Button>
      )}
      summary={summary}
      customFields={customFields}
      customValues={customValues}
      serverSnapshot={serverSnapshot}
      footer={footer}
      departments={departments}
    />
    {leaving && <LastWorkingDayDialog businessId={businessId} employees={leaving.employees} today={today} onClose={() => setLeaving(null)} onDone={() => { leaving.clear(); setLeaving(null); }} />}
    {raising && <RaiseSalariesDialog businessId={businessId} employeeIds={raising.employeeIds} currency={currency} minorUnit={minorUnit} nextPeriod={nextPeriod} thisPeriod={today.slice(0, 7)} onClose={() => setRaising(null)} onDone={() => { raising.clear(); setRaising(null); }} />}
    </>
  );
}
