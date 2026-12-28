import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { addMinor } from "@/modules/accounting/calculations/money";
import { openAdvances } from "./advance-service";
import { readEmployee, readEmployees, type EmployeeRecord } from "./employee-service";
import { calculateUaeEosb } from "./eosb-calculator";
import { gratuityOwed, gratuityPaidByEmployee, provisionByEmployee, unpaidServiceDays, type GratuityPaid } from "./gratuity-accrual-service";
import { shiftPeriod } from "../payroll-periods";
import { readCorrections } from "./corrections";
import { leaveBalances, recordedUnpaidLeave } from "./leave-service";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

/** `left`: gone, and the final payslip is still to be made. */
export type EndOfServiceStatus = "working" | "left" | "settled";

export type EndOfServiceRow = {
  id: string;
  name: string;
  /** The Employee ID. */
  code: string | null;
  departmentId: string | null;
  department: string | null;
  joiningDate: string | null;
  leavingDate: string | null;
  /** The day service is counted to: today, or the last working day. Null before it starts, or when a date is missing. */
  servedUntil: string | null;
  serviceDays: number | null;
  basicSalaryMinor: number;
  /** What is owed today; null for someone not entitled, or while it cannot be worked out. */
  gratuityMinor: number | null;
  setAsideMinor: number;
  status: EndOfServiceStatus;
};

/** A payslip dated ahead settles as well. */
const EVER = "9999-12-31";

/** Employees with a posted payslip for the month they left in, or a later one. */
const paidToTheEnd = (sqlite: Sqlite) => new Set(sqlite.prepare(`
  SELECT DISTINCT e.id FROM employees e INNER JOIN payslips p ON p.employee_id = e.id AND p.document_status = 'posted'
  WHERE e.leaving_date IS NOT NULL AND p.period >= substr(e.leaving_date, 1, 7)
`).pluck().all() as string[]);

/** Reads what no employee record holds, once for everybody. */
function readSettled(sqlite: Sqlite) {
  return { paid: gratuityPaidByEmployee(sqlite, EVER), setAside: provisionByEmployee(sqlite), finished: paidToTheEnd(sqlite), unpaidDays: unpaidServiceDays(sqlite, "9999-12") };
}

function rowOf(employee: EmployeeRecord, today: string, { paid, setAside, finished, unpaidDays }: ReturnType<typeof readSettled>): EndOfServiceRow {
  const { id, joiningDate, leavingDate, basicSalaryMinor } = employee;
  const left = leavingDate !== null && leavingDate <= today;
  // Someone inactive without a leaving date is gone too, but nobody knows since when.
  const until = left ? leavingDate : employee.isActive ? today : null;
  const servedUntil = joiningDate && until && joiningDate <= until ? until : null;
  const gratuityPaid: GratuityPaid | undefined = paid.get(id);
  const gratuityMinor = !employee.gratuityEligible ? null : gratuityPaid?.settled ? 0
    : servedUntil && basicSalaryMinor > 0 ? gratuityOwed({ joiningDate: joiningDate!, leavingDate, basicSalaryMinor, unpaidDays: unpaidDays.get(id) }, today, gratuityPaid).owedMinor : null;
  const nothingOwed = gratuityMinor === 0 || !employee.gratuityEligible;
  const settled = gratuityPaid?.settled
    || (left && nothingOwed && (finished.has(id) || !employee.isActive))
    || (!left && !employee.isActive && (nothingOwed || Boolean(gratuityPaid?.amount)));
  return {
    id, name: employee.name, code: employee.code, departmentId: employee.departmentId, department: employee.departmentName, joiningDate, leavingDate, servedUntil,
    serviceDays: servedUntil ? calculateUaeEosb({ joiningDate: joiningDate!, terminationDate: servedUntil, basicSalaryMinor: 0 }).netServiceDays : null,
    basicSalaryMinor, gratuityMinor, setAsideMinor: setAside.get(id) ?? 0,
    status: settled ? "settled" : left || !employee.isActive ? "left" : "working",
  };
}

/** Everybody's end of service: those still to be settled first, then by name. The number of queries does not depend on the number of employees. */
export function listEndOfService(businessId: string, userId: string): EndOfServiceRow[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const today = getBusinessTodayIso();
  const settled = readSettled(sqlite);
  return readEmployees(sqlite).map((employee) => rowOf(employee, today, settled)).sort((a, b) => Number(b.status === "left") - Number(a.status === "left"));
}

/** What the two leave fields start with: days of unpaid leave taken, and annual leave left on the last day (null when that is not known). */
type SettlementLeave = { unpaidDays: number | null; unusedDays: number | null };

export type Settlement = Pick<EndOfServiceRow, "id" | "name" | "joiningDate" | "basicSalaryMinor" | "setAsideMinor" | "status"> & {
  gratuityEligible: boolean;
  /** Gratuity on posted payslips since they joined, and whether that settled it. */
  gratuityPaid: GratuityPaid;
  advancesMinor: number;
  lastDay: string;
  leave: SettlementLeave;
};

/** Days that are no service, up to a last working day: on posted payslips, changed since, and recorded for months still to be posted. */
function unpaidDaysUntil(sqlite: Sqlite, employeeId: string, lastDay: string, postedDays: number) {
  const period = lastDay.slice(0, 7);
  const done = new Set(sqlite.prepare("SELECT period FROM payslips WHERE employee_id = ? AND document_status = 'posted' AND salary_minor > 0").pluck().all(employeeId) as string[]);
  const recorded = recordedUnpaidLeave(sqlite, { since: shiftPeriod(period, -11), until: period, employeeId });
  const open = Array.from({ length: 12 }, (_, index) => shiftPeriod(period, -index)).filter((month) => !done.has(month));
  const changed = readCorrections(sqlite, period, { employeeId, lastDay }).get(employeeId)?.unpaidMicros ?? 0;
  return Math.max(0, postedDays + (changed + open.reduce((days, month) => days + recorded(employeeId, month, lastDay), 0)) / 1_000_000);
}

/**
 * What one person's settlement starts from, on the last working day given (the
 * one on the employee, or today). The basic salary is the one of that day, also
 * when it was entered ahead.
 */
export function getSettlement(businessId: string, userId: string, employeeId: string, asOf?: string): Settlement | null {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const today = getBusinessTodayIso();
  const found = readEmployee(sqlite, employeeId);
  if (!found) return null;
  const lastDay = asOf ?? found.leavingDate ?? today;
  const employee = readEmployee(sqlite, employeeId, lastDay.slice(0, 7))!;
  const settled = readSettled(sqlite);
  const { id, name, joiningDate, basicSalaryMinor, setAsideMinor, status } = rowOf(employee, today, settled);
  const leftMicros = joiningDate && joiningDate <= lastDay ? leaveBalances(sqlite, [{ ...employee, leavingDate: lastDay }], lastDay).get(employeeId)?.leftMicros : undefined;
  return {
    id, name, joiningDate, basicSalaryMinor, setAsideMinor, status,
    gratuityEligible: employee.gratuityEligible,
    gratuityPaid: gratuityPaidByEmployee(sqlite, EVER, lastDay).get(id) ?? { amount: 0, settled: false },
    advancesMinor: addMinor(openAdvances(sqlite, { period: lastDay.slice(0, 7), employeeId }).map((advance) => advance.balanceMinor)),
    lastDay,
    leave: {
      unpaidDays: unpaidDaysUntil(sqlite, id, lastDay, settled.unpaidDays.get(id) ?? 0) || null,
      // To the half day; none when more was taken than earned.
      unusedDays: leftMicros === undefined ? null : Math.max(0, Math.round(leftMicros / 500_000) / 2),
    },
  };
}
