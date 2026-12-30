import { getBusinessDb } from "@/core/db/business";
import { formatMoney, getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { addMinor } from "@/modules/accounting/calculations/money";
import { getBaseCurrency } from "@/modules/currency/currency";
import { paidTooMuchText } from "../paid-too-much-text";
import { gratuityText, unusedLeaveText } from "../payroll-text";
import { settlementAmounts } from "../settlement";
import { openAdvances } from "./advance-service";
import { readPaidTooMuch, type PaidTooMuch } from "./corrections";
import { readEmployee, readEmployees, type EmployeeRecord } from "./employee-service";
import { calculateUaeEosb } from "./eosb-calculator";
import { gratuityOwed, gratuityPaidByEmployee, provisionByEmployee, type GratuityPaid } from "./gratuity-accrual-service";
import { leaveBalances, nextBalance, recordedUnpaidLeave } from "./leave-service";
import { itemOfKind, netOf, payLines, type PayslipDraftLine } from "./pay-lines";
import { readLastEntries } from "./payroll-entries";
import { readMonthRow } from "./payroll-month-service";
import { payslipPaidSql } from "./payroll-sql";
import { readPayslipItems } from "./payslip-item-service";
import { getPayslipDefaults, readFinalPayslip, settlesLeaving, type FinalPayslip } from "./payslip-service";
import { unpaidDaysOnLeaving, unpaidDaysUntil } from "./unpaid-days";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

/** `starting`: the first day is still to come. `left`: gone, and the final payslip is still to be made. */
export type EndOfServiceStatus = "starting" | "working" | "left" | "settled";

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

/** Employees with a posted payslip that has the salary of the month they left in, or of a later one. One without items was written by hand or imported, and is the salary. */
const paidToTheEnd = (sqlite: Sqlite) => new Set(sqlite.prepare(`
  SELECT DISTINCT e.id FROM employees e INNER JOIN payslips p ON p.employee_id = e.id AND p.document_status = 'posted'
  WHERE e.leaving_date IS NOT NULL AND p.period >= substr(e.leaving_date, 1, 7)
    AND (p.salary_minor > 0 OR NOT EXISTS (SELECT 1 FROM payslip_lines l WHERE l.payslip_id = p.id AND l.type = 'earnings' AND l.item_id IS NOT NULL))
`).pluck().all() as string[]);

type DraftPayslip = { employeeId: string; id: string; number: string; period: string; netMinor: number };
/** Payslips of somebody employed now that are still drafts, the final one left out. */
const readDrafts = (sqlite: Sqlite, employeeId?: string) => sqlite.prepare(`
  SELECT p.employee_id AS employeeId, p.id, p.payslip_number AS number, p.period, p.net_amount_minor AS netMinor FROM payslips p INNER JOIN employees e ON e.id = p.employee_id
  WHERE p.document_status = 'draft' AND p.last_day IS NULL AND p.period >= COALESCE(substr(e.joining_date, 1, 7), '') ${employeeId ? "AND p.employee_id = ?" : ""} ORDER BY p.period, p.rowid
`).all(...(employeeId ? [employeeId] : [])) as DraftPayslip[];

/**
 * Whether pay is due for the month somebody left in, as the month works it out.
 * Once a payslip settled their leaving, a month before payroll was kept here,
 * and before they were entered, was paid elsewhere.
 */
function lastPay(sqlite: Sqlite) {
  const [items, entries] = [readPayslipItems(sqlite), readLastEntries(sqlite)];
  const { since, until } = sqlite.prepare("SELECT COALESCE(substr(MIN(leaving_date), 1, 7), '9999-12') AS since, COALESCE(substr(MAX(leaving_date), 1, 7), '0000-01') AS until FROM employees").get() as { since: string; until: string };
  const recorded = recordedUnpaidLeave(sqlite, { since, until });
  const firstPaid = (sqlite.prepare("SELECT MIN(period) FROM payslips WHERE salary_minor > 0 AND document_status <> 'void'").pluck().get() as string | null) ?? "9999-12";
  return (employee: EmployeeRecord, isSettled: boolean) => {
    const period = employee.leavingDate!.slice(0, 7);
    if (isSettled && period < firstPaid && period < employee.createdAt.slice(0, 7)) return false;
    return netOf(payLines({ employee, period, items, entries: entries.get(employee.id), leaveMicros: recorded(employee.id, period, employee.leavingDate) })) > 0;
  };
}

/** Reads what no employee record holds, once for everybody. */
function readSettled(sqlite: Sqlite, today: string, employeeId?: string) {
  const currency = getBaseCurrency(sqlite);
  return {
    paid: gratuityPaidByEmployee(sqlite, EVER), setAside: provisionByEmployee(sqlite), finished: paidToTheEnd(sqlite), unpaidDays: unpaidDaysUntil(sqlite, today, { employeeId }), tooMuch: readPaidTooMuch(sqlite, { employeeId }),
    drafted: new Set(readDrafts(sqlite, employeeId).map((draft) => draft.employeeId)), isPayDue: lastPay(sqlite),
    money: (minor: number) => formatMoney(minor, currency.code, currency.minor_unit),
  };
}

function rowOf(employee: EmployeeRecord, today: string, { paid, setAside, finished, unpaidDays, tooMuch, drafted, isPayDue, money }: ReturnType<typeof readSettled>): EndOfServiceRow {
  const { id, joiningDate, leavingDate, basicSalaryMinor } = employee;
  const left = leavingDate !== null && leavingDate <= today;
  // Someone switched off without a leaving date is gone too, but nobody knows since when.
  const isOff = !leavingDate && !employee.isActive;
  const until = left ? leavingDate : isOff ? null : today;
  const servedUntil = joiningDate && until && joiningDate <= until ? until : null;
  const gratuityPaid: GratuityPaid | undefined = paid.get(id);
  const gratuityMinor = !employee.gratuityEligible ? null : gratuityPaid?.settled ? 0
    : servedUntil && basicSalaryMinor > 0 ? gratuityOwed({ joiningDate: joiningDate!, leavingDate, basicSalaryMinor, unpaidDays: unpaidDays.get(id) }, today, gratuityPaid).owedMinor : null;
  const nothingOwed = gratuityMinor === 0 || !employee.gratuityEligible;
  const over = tooMuch.get(id);
  // Nobody is settled while a payslip of theirs is a draft, or the month they left in is still to be paid.
  const settled = !over && !drafted.has(id) && (isOff ? nothingOwed || Boolean(gratuityPaid?.amount)
    : (Boolean(gratuityPaid?.settled) || (left && nothingOwed)) && (finished.has(id) || !isPayDue(employee, Boolean(gratuityPaid?.settled))));
  return {
    id, name: employee.name, code: employee.code, departmentId: employee.departmentId, department: employee.departmentName, joiningDate, leavingDate, servedUntil,
    serviceDays: servedUntil ? calculateUaeEosb({ joiningDate: joiningDate!, terminationDate: servedUntil, basicSalaryMinor: 0 }).netServiceDays : null,
    basicSalaryMinor, gratuityMinor, setAsideMinor: setAside.get(id) ?? 0,
    status: settled ? "settled" : left || isOff ? "left" : joiningDate && joiningDate > today ? "starting" : "working",
    paidTooMuch: over ? over.map((entry) => paidTooMuchText(entry, money)).join(" ") : null,
  };
}

/** Everybody's end of service, but for who has not started yet: those still to be settled first, then by name. The number of queries does not depend on the number of employees. */
export function listEndOfService(businessId: string, userId: string): EndOfServiceRow[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const today = getBusinessTodayIso();
  const settled = readSettled(sqlite, today);
  return readEmployees(sqlite).map((employee) => rowOf(employee, today, settled)).filter((row) => row.status !== "starting").sort((a, b) => Number(b.status === "left") - Number(a.status === "left"));
}

/** What the two leave fields start with: days of unpaid leave taken, and annual leave left on the last day (null when that is not known, then with the balance set for a later day). */
type SettlementLeave = { unpaidDays: number | null; unusedDays: number | null; setLater: { day: string; micros: number } | null };

/** What the settlement is worked out with instead: the days typed on its page, or the amounts themselves. */
export type SettlementInput = { unpaidDays?: number; unusedDays?: number; gratuityMinor?: number; leaveMinor?: number };

export type FinalPay = {
  /** Exactly the lines "Make final payslip" opens with. */
  lines: PayslipDraftLine[];
  netMinor: number;
  /** Advances the pay does not reach. */
  advancesLeftMinor: number;
  /** The draft payslip that has the month's salary: these lines leave it out, so it is posted or deleted first. */
  salaryDraft: string | null;
};

/** Pay the settlement does not hold: a payslip still a draft, or the last month without one (`payslip` null). */
export type OpenPay = { period: string; netMinor: number; payslip: { id: string; number: string } | null };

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
  open: OpenPay[];
  /** Posted payslips not paid yet, the final one left out. */
  salaryDueMinor: number;
};

/** Gratuity and unused leave as payslip lines; `getPayslipDefaults` adds the salary, the corrections and the advances. */
function settlementLines(sqlite: Sqlite, settlement: Pick<Settlement, "joiningDate" | "basicSalaryMinor" | "gratuityEligible" | "gratuityPaid" | "advancesMinor" | "lastDay" | "leave">, input: SettlementInput): PayslipDraftLine[] {
  const { joiningDate, basicSalaryMinor, gratuityEligible, lastDay } = settlement;
  const unusedDays = input.unusedDays ?? (input.leaveMinor === undefined ? settlement.leave.unusedDays ?? 0 : 0);
  const amounts = joiningDate && basicSalaryMinor && joiningDate <= lastDay ? settlementAmounts({ ...settlement, joiningDate }, { lastDay, unpaidDays: input.unpaidDays ?? settlement.leave.unpaidDays ?? 0, unusedDays }) : null;
  const items = readPayslipItems(sqlite);
  const lineOf = (kind: "gratuity" | "leave_salary", amountMinor: number, description: string, days = 0): PayslipDraftLine[] => {
    const item = itemOfKind(items, kind);
    const quantityMicros = Math.round(days * 1_000_000);
    return item && amountMinor > 0 ? [{ itemId: item.id, itemKind: item.kind, type: "earnings", description, accountId: item.accountId, amountMinor, quantityMicros: quantityMicros || null, advanceId: null }] : [];
  };
  const paidDays = input.leaveMinor === undefined ? unusedDays : 0;
  return [
    ...lineOf("gratuity", gratuityEligible ? input.gratuityMinor ?? amounts?.gratuityMinor ?? 0 : 0, joiningDate ? gratuityText(joiningDate, lastDay) : "Gratuity"),
    ...lineOf("leave_salary", input.leaveMinor ?? amounts?.leaveMinor ?? 0, unusedLeaveText(paidDays), paidDays),
  ];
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
  const settled = readSettled(sqlite, today, employeeId);
  const { id, name, joiningDate, basicSalaryMinor, setAsideMinor, status } = rowOf(employee, today, settled);
  const leftMicros = joiningDate && joiningDate <= lastDay ? leaveBalances(sqlite, [{ ...employee, leavingDate: lastDay }], lastDay).get(employeeId)?.leftMicros : undefined;
  const known = {
    id, name, joiningDate, basicSalaryMinor, setAsideMinor, status, lastDay,
    gratuityEligible: employee.gratuityEligible,
    gratuityPaid: gratuityPaidByEmployee(sqlite, EVER, lastDay).get(id) ?? { amount: 0, settled: false },
    advancesMinor: addMinor(openAdvances(sqlite, { period, employeeId }).map((advance) => advance.balanceMinor)),
    leave: {
      unpaidDays: unpaidDaysOnLeaving(sqlite, found, lastDay) ?? null,
      // To the half day; none when more was taken than earned.
      unusedDays: leftMicros === undefined ? null : Math.max(0, Math.round(leftMicros / 500_000) / 2),
      setLater: leftMicros === undefined ? nextBalance(sqlite, employeeId, lastDay) : null,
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
  const lastMonth = isDone && !settled.finished.has(employeeId) && settled.isPayDue({ ...employee, leavingDate: payslip!.lastDay }, true) ? readMonthRow(sqlite, employeeId, payslip!.lastDay!.slice(0, 7)) : null;
  const open: OpenPay[] = [
    ...readDrafts(sqlite, employeeId).map(({ id, number, period, netMinor }) => ({ period, netMinor, payslip: { id, number } })),
    ...(lastMonth?.status === "not_made" && lastMonth.netMinor > 0 ? [{ period: payslip!.lastDay!.slice(0, 7), netMinor: lastMonth.netMinor, payslip: null }] : []),
  ];
  const netMinor = netOf(lines);
  const takenBack = new Set(netMinor < 0 ? [] : lines.flatMap((line) => (line.type === "deduction" && line.correctsPeriod ? [line.correctsPeriod] : [])));
  const settlement: Settlement = {
    ...known, final, open,
    pay: defaults && { lines, netMinor, salaryDraft: defaults.salaryDraft, advancesLeftMinor: known.advancesMinor - addMinor(lines.flatMap((line) => (line.advanceId ? [line.amountMinor] : []))) },
    // Once there is a final payslip, the leaving date on the employee counts. Somebody who only might leave today was paid nothing too much.
    tooMuch: (isDone || asOf || found.leavingDate ? readPaidTooMuch(sqlite, isDone ? { employeeId } : { employeeId, lastDay }).get(id) ?? [] : []).filter((entry) => !takenBack.has(entry.period)),
    salaryDueMinor: sqlite.prepare(`SELECT COALESCE(SUM(p.net_amount_minor - ${payslipPaidSql("p")}), 0) FROM payslips p WHERE p.employee_id = ? AND p.document_status = 'posted' AND p.id <> ?`).pluck().get(employeeId, payslip?.id ?? "") as number,
  };
  return { settlement, defaults };
}
