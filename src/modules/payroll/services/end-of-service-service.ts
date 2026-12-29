import { getBusinessDb } from "@/core/db/business";
import { formatMoney, getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { addMinor } from "@/modules/accounting/calculations/money";
import { getBaseCurrency } from "@/modules/currency/currency";
import { paidTooMuchText } from "../paid-too-much-text";
import { settlementAmounts } from "../settlement";
import { openAdvances } from "./advance-service";
import { readPaidTooMuch, type PaidTooMuch } from "./corrections";
import { readEmployee, readEmployees, type EmployeeRecord } from "./employee-service";
import { calculateUaeEosb } from "./eosb-calculator";
import { gratuityOwed, gratuityPaidByEmployee, provisionByEmployee, type GratuityPaid } from "./gratuity-accrual-service";
import { leaveBalances } from "./leave-service";
import { daysText, itemOfKind, netOf, type PayslipDraftLine } from "./pay-lines";
import { payslipPaidSql } from "./payroll-sql";
import { readPayslipItems } from "./payslip-item-service";
import { getPayslipDefaults, readFinalPayslip, settlesLeaving, type FinalPayslip } from "./payslip-service";
import { unpaidDaysUntil } from "./unpaid-days";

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
  /** What posted payslips paid for days after the last working day, in words. Nobody is settled while there is any. */
  paidTooMuch: string | null;
};

/** A payslip dated ahead settles as well. */
const EVER = "9999-12-31";

/** Employees with a posted payslip for the month they left in, or a later one. */
const paidToTheEnd = (sqlite: Sqlite) => new Set(sqlite.prepare(`
  SELECT DISTINCT e.id FROM employees e INNER JOIN payslips p ON p.employee_id = e.id AND p.document_status = 'posted'
  WHERE e.leaving_date IS NOT NULL AND p.period >= substr(e.leaving_date, 1, 7)
`).pluck().all() as string[]);

/** Reads what no employee record holds, once for everybody. */
function readSettled(sqlite: Sqlite, today: string, employeeId?: string) {
  const currency = getBaseCurrency(sqlite);
  return {
    paid: gratuityPaidByEmployee(sqlite, EVER), setAside: provisionByEmployee(sqlite), finished: paidToTheEnd(sqlite), unpaidDays: unpaidDaysUntil(sqlite, today, { employeeId }), tooMuch: readPaidTooMuch(sqlite, { employeeId }),
    money: (minor: number) => formatMoney(minor, currency.code, currency.minor_unit),
  };
}

function rowOf(employee: EmployeeRecord, today: string, { paid, setAside, finished, unpaidDays, tooMuch, money }: ReturnType<typeof readSettled>): EndOfServiceRow {
  const { id, joiningDate, leavingDate, basicSalaryMinor } = employee;
  const left = leavingDate !== null && leavingDate <= today;
  // Someone inactive without a leaving date is gone too, but nobody knows since when.
  const until = left ? leavingDate : employee.isActive ? today : null;
  const servedUntil = joiningDate && until && joiningDate <= until ? until : null;
  const gratuityPaid: GratuityPaid | undefined = paid.get(id);
  const gratuityMinor = !employee.gratuityEligible ? null : gratuityPaid?.settled ? 0
    : servedUntil && basicSalaryMinor > 0 ? gratuityOwed({ joiningDate: joiningDate!, leavingDate, basicSalaryMinor, unpaidDays: unpaidDays.get(id) }, today, gratuityPaid).owedMinor : null;
  const nothingOwed = gratuityMinor === 0 || !employee.gratuityEligible;
  const over = tooMuch.get(id);
  const settled = !over && (gratuityPaid?.settled
    || (left && nothingOwed && (finished.has(id) || !employee.isActive))
    || (!left && !employee.isActive && (nothingOwed || Boolean(gratuityPaid?.amount))));
  return {
    id, name: employee.name, code: employee.code, departmentId: employee.departmentId, department: employee.departmentName, joiningDate, leavingDate, servedUntil,
    serviceDays: servedUntil ? calculateUaeEosb({ joiningDate: joiningDate!, terminationDate: servedUntil, basicSalaryMinor: 0 }).netServiceDays : null,
    basicSalaryMinor, gratuityMinor, setAsideMinor: setAside.get(id) ?? 0,
    status: settled ? "settled" : left || !employee.isActive ? "left" : "working",
    paidTooMuch: over ? over.map((entry) => paidTooMuchText(entry, money)).join(" ") : null,
  };
}

/** Everybody's end of service: those still to be settled first, then by name. The number of queries does not depend on the number of employees. */
export function listEndOfService(businessId: string, userId: string): EndOfServiceRow[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const today = getBusinessTodayIso();
  const settled = readSettled(sqlite, today);
  return readEmployees(sqlite).map((employee) => rowOf(employee, today, settled)).sort((a, b) => Number(b.status === "left") - Number(a.status === "left"));
}

/** What the two leave fields start with: days of unpaid leave taken, and annual leave left on the last day (null when that is not known). */
type SettlementLeave = { unpaidDays: number | null; unusedDays: number | null };

/** What the settlement is worked out with instead: the days typed on its page, or the amounts themselves. */
export type SettlementInput = { unpaidDays?: number; unusedDays?: number; gratuityMinor?: number; leaveMinor?: number };

export type FinalPay = {
  /** Exactly the lines "Make final payslip" opens with. */
  lines: PayslipDraftLine[];
  netMinor: number;
  /** Advances the pay does not reach. */
  advancesLeftMinor: number;
};

export type Settlement = Pick<EndOfServiceRow, "id" | "name" | "joiningDate" | "basicSalaryMinor" | "setAsideMinor" | "status"> & {
  gratuityEligible: boolean;
  /** Gratuity on posted payslips since they joined, and whether that settled it. */
  gratuityPaid: GratuityPaid;
  advancesMinor: number;
  lastDay: string;
  leave: SettlementLeave;
  /** The payslip that settles their leaving, once there is one, with its lines. `isDone`: nothing is left to another one. */
  final: (FinalPayslip & { lines: { type: "earnings" | "deduction"; description: string; amountMinor: number }[]; isDone: boolean }) | null;
  /** What a final payslip pays now; null once there is one, or while a date or the salary is missing. */
  pay: FinalPay | null;
  /** Posted payslips that pay days after the last working day, and that the final payslip does not take back. */
  tooMuch: PaidTooMuch[];
  /** Posted payslips not paid yet, the final one left out. */
  salaryDueMinor: number;
};

/** Gratuity and unused leave as payslip lines; `getPayslipDefaults` adds the salary, the corrections and the advances. */
function settlementLines(sqlite: Sqlite, settlement: Pick<Settlement, "joiningDate" | "basicSalaryMinor" | "gratuityEligible" | "gratuityPaid" | "advancesMinor" | "lastDay" | "leave">, input: SettlementInput): PayslipDraftLine[] {
  const { joiningDate, basicSalaryMinor, gratuityEligible, lastDay } = settlement;
  const unusedDays = input.unusedDays ?? (input.leaveMinor === undefined ? settlement.leave.unusedDays ?? 0 : 0);
  const amounts = joiningDate && basicSalaryMinor && joiningDate <= lastDay ? settlementAmounts({ ...settlement, joiningDate }, { lastDay, unpaidDays: input.unpaidDays ?? settlement.leave.unpaidDays ?? 0, unusedDays }) : null;
  const items = readPayslipItems(sqlite);
  const lineOf = (kind: "gratuity" | "leave_salary", amountMinor: number, days = 0): PayslipDraftLine[] => {
    const item = itemOfKind(items, kind);
    const quantityMicros = Math.round(days * 1_000_000);
    return item && amountMinor > 0 ? [{ itemId: item.id, itemKind: item.kind, type: "earnings", description: quantityMicros ? `${item.name} (${daysText(quantityMicros)})` : item.name, accountId: item.accountId, amountMinor, quantityMicros: quantityMicros || null, advanceId: null }] : [];
  };
  return [...lineOf("gratuity", gratuityEligible ? input.gratuityMinor ?? amounts?.gratuityMinor ?? 0 : 0), ...lineOf("leave_salary", input.leaveMinor ?? amounts?.leaveMinor ?? 0, input.leaveMinor === undefined ? unusedDays : 0)];
}

/**
 * What one person's settlement starts from, on the last working day given (the
 * one on the employee, or today), and the final payslip that comes of it. The
 * basic salary is the one of that day, also when it was entered ahead.
 */
export function getSettlement(businessId: string, userId: string, employeeId: string, asOf?: string, input: SettlementInput = {}): Settlement | null {
  return workOutSettlement(businessId, userId, employeeId, asOf, input)?.settlement ?? null;
}

/** The same with what the form of a new final payslip starts from. */
export function workOutSettlement(businessId: string, userId: string, employeeId: string, asOf?: string, input: SettlementInput = {}) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const today = getBusinessTodayIso();
  const found = readEmployee(sqlite, employeeId);
  if (!found) return null;
  const lastDay = asOf ?? found.leavingDate ?? today;
  const period = lastDay.slice(0, 7);
  const employee = readEmployee(sqlite, employeeId, period)!;
  const { id, name, joiningDate, basicSalaryMinor, setAsideMinor, status } = rowOf(employee, today, readSettled(sqlite, today, employeeId));
  const leftMicros = joiningDate && joiningDate <= lastDay ? leaveBalances(sqlite, [{ ...employee, leavingDate: lastDay }], lastDay).get(employeeId)?.leftMicros : undefined;
  const known = {
    id, name, joiningDate, basicSalaryMinor, setAsideMinor, status, lastDay,
    gratuityEligible: employee.gratuityEligible,
    gratuityPaid: gratuityPaidByEmployee(sqlite, EVER, lastDay).get(id) ?? { amount: 0, settled: false },
    advancesMinor: addMinor(openAdvances(sqlite, { period, employeeId }).map((advance) => advance.balanceMinor)),
    leave: {
      unpaidDays: unpaidDaysUntil(sqlite, lastDay, { employeeId, leaving: lastDay }).get(id) ?? null,
      // To the half day; none when more was taken than earned.
      unusedDays: leftMicros === undefined ? null : Math.max(0, Math.round(leftMicros / 500_000) / 2),
    },
  };
  const payslip = readFinalPayslip(sqlite, employeeId);
  const isDone = settlesLeaving(payslip, lastDay);
  const final = payslip && {
    ...payslip, isDone,
    lines: sqlite.prepare("SELECT type, description, amount_minor AS amountMinor FROM payslip_lines WHERE payslip_id = ? ORDER BY type = 'deduction', position, rowid").all(payslip.id) as { type: "earnings" | "deduction"; description: string; amountMinor: number }[],
  };
  const defaults = isDone || !joiningDate || joiningDate > lastDay ? null : getPayslipDefaults(businessId, userId, employeeId, period, { final: { lastDay, lines: settlementLines(sqlite, known, input) } });
  const lines = defaults?.lines ?? [];
  const netMinor = netOf(lines);
  const takenBack = new Set(netMinor < 0 ? [] : lines.flatMap((line) => (line.type === "deduction" && line.correctsPeriod ? [line.correctsPeriod] : [])));
  const settlement: Settlement = {
    ...known, final,
    pay: defaults && { lines, netMinor, advancesLeftMinor: known.advancesMinor - addMinor(lines.flatMap((line) => (line.advanceId ? [line.amountMinor] : []))) },
    // Once there is a final payslip, the leaving date on the employee counts. Somebody who only might leave today was paid nothing too much.
    tooMuch: (isDone || asOf || found.leavingDate ? readPaidTooMuch(sqlite, isDone ? { employeeId } : { employeeId, lastDay }).get(id) ?? [] : []).filter((entry) => !takenBack.has(entry.period)),
    salaryDueMinor: sqlite.prepare(`SELECT COALESCE(SUM(p.net_amount_minor - ${payslipPaidSql("p")}), 0) FROM payslips p WHERE p.employee_id = ? AND p.document_status = 'posted' AND p.id <> ?`).pluck().get(employeeId, payslip?.id ?? "") as number,
  };
  return { settlement, defaults };
}
