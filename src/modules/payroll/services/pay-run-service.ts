import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { payRunInputSchema, type PayMethod, type PayRunInput } from "../payroll-input";
import { unpaidLeaveMinor, wageOf, wagesDueOn, type LeavePay } from "../payroll-rules";
import { daysInPeriod, isPeriod, periodEnd, periodStart } from "../payroll-periods";
import { openAdvances, type OpenAdvance } from "./advance-service";
import { readEmployees, type EmployeeRecord } from "./employee-service";
import { payslipPaidSql } from "./payroll-sql";
import { advanceLines, holdsSalary, leavePayOf, netOf, payStatusOf, postPayslipToLedger, salaryLines, savePayslip, type PayslipDraftLine, type PayslipPayStatus, type PayslipStatus } from "./payslip-service";
import { readPayslipItems, type PayslipItemRecord } from "./payslip-item-service";

/**
 * One month's payroll on one screen: every employee with their normal pay,
 * the items that change from month to month, and the advances due. Payslips
 * are ordinary ones (payslip-service.ts); the run only makes and posts many
 * at a time, and never a second one for the same employee and month.
 */

/** `days`: unpaid leave is typed in days, and takes off the pay of those days. */
type PayRunColumn = { itemId: string; name: string; type: "earnings" | "deduction"; unit: "amount" | "days" };
type PayRunAdvance = Pick<OpenAdvance, "id" | "advanceNumber" | "date" | "amountMinor" | "balanceMinor"> & { deductionMinor: number };
export type PayRunRow = {
  employeeId: string;
  name: string;
  code: string | null;
  department: string | null;
  payMethod: PayMethod;
  payslip: { id: string; number: string; status: PayslipPayStatus; netMinor: number; balanceMinor: number } | null;
  /** More payslips of the month (a bonus, a final settlement), opened from the payslips list. */
  otherPayslips: number;
  /** Normal pay, less fixed deductions; what this screen does not change. */
  salaryMinor: number;
  /** "17 of 31 days" for someone who joined or left in the month. */
  note: string | null;
  /** For a draft made before the employee's salary was changed: the same figures with the new one. */
  newSalary: { salaryMinor: number; wageMinor: number; fixedDeductionsMinor: number; leave: LeavePay } | null;
  /** A final payslip keeps its own date in the run; null for everyone who gets the run's date. */
  ownDate: string | null;
  /** The payslip as this row shows it, sent back when it is saved. */
  seen: string;
  /** What that salary is as a wage and as fixed deductions (payroll-rules.ts), for the notes on deductions. */
  wageMinor: number;
  fixedDeductionsMinor: number;
  extras: Record<string, number>;
  unpaidDaysMicros: number;
  /** What days of unpaid leave are taken from. */
  leave: LeavePay;
  advances: PayRunAdvance[];
};
export type PayRun = { period: string; date: string; /** The day these wages are due. */ dueOn: string; columns: PayRunColumn[]; rows: PayRunRow[] };

/** Whether a line belongs in one of the run's columns. Unpaid leave entered as an amount, without days, stays as it is. */
/** A final payslip is made for its own day, not the run's. */
const ownDateOf = (employee: EmployeeRecord, period: string, payslip: MonthPayslip | undefined) =>
  (payslip?.status === "draft" && employee.leavingDate && employee.leavingDate >= periodStart(period) && employee.leavingDate <= periodEnd(period) && payslip.date !== periodEnd(period) ? payslip.date : null);

function columnOf(items: readonly PayslipItemRecord[]) {
  const variable = new Map(items.filter((item) => item.isVariable).map((item) => [item.id, item.kind]));
  return (line: { itemId: string | null; quantityMicros: number | null }) => {
    if (!line.itemId || !variable.has(line.itemId)) return false;
    return variable.get(line.itemId) !== "unpaid_leave" || Boolean(line.quantityMicros);
  };
}

type StoredLine = PayslipDraftLine & { payslipId: string };
type MonthPayslip = { id: string; employeeId: string; number: string; date: string; updatedAt: string; status: PayslipStatus; netMinor: number; paidMinor: number };

function readMonth(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], period: string) {
  const payslips = sqlite.prepare(`
    SELECT p.id, p.employee_id AS employeeId, p.payslip_number AS number, p.date, p.updated_at AS updatedAt, p.document_status AS status, p.net_amount_minor AS netMinor, ${payslipPaidSql("p")} AS paidMinor
    FROM payslips p WHERE p.period = ? AND p.document_status <> 'void' ORDER BY p.rowid
  `).all(period) as MonthPayslip[];
  const lines = sqlite.prepare(`
    SELECT l.payslip_id AS payslipId, l.item_id AS itemId, i.kind AS itemKind, l.type, l.description, l.account_id AS accountId, l.amount_minor AS amountMinor, l.quantity_micros AS quantityMicros, l.advance_id AS advanceId
    FROM payslip_lines l INNER JOIN payslips p ON p.id = l.payslip_id AND p.period = ? AND p.document_status <> 'void' LEFT JOIN payslip_items i ON i.id = l.item_id ORDER BY l.position
  `).all(period) as StoredLine[];
  const linesOf = new Map<string, StoredLine[]>();
  for (const line of lines) linesOf.set(line.payslipId, [...(linesOf.get(line.payslipId) ?? []), line]);
  const byEmployee = new Map<string, typeof payslips>();
  for (const payslip of payslips) byEmployee.set(payslip.employeeId, [...(byEmployee.get(payslip.employeeId) ?? []), payslip]);
  return { byEmployee, linesOf };
}

const seenOf = (payslip: MonthPayslip | undefined) => (payslip ? `${payslip.id}:${payslip.updatedAt}` : "");

/**
 * The pay a draft holds, without the run's columns and advances, and the same
 * with the employee's salary as it is now when that is another one. Whatever
 * is not part of their normal pay (an air ticket, gratuity, a line written by
 * hand) stays in both.
 */
function draftPay(employee: EmployeeRecord, period: string, pay: readonly StoredLine[], inColumn: (line: PayslipDraftLine) => boolean) {
  const normal = new Set(employee.payItems.map((item) => item.itemId));
  const isSalary = (line: PayslipDraftLine) => line.itemKind === "basic" || (line.itemId !== null && normal.has(line.itemId));
  const mine = pay.filter(isSalary);
  const current = salaryLines(employee, period).filter((line) => !inColumn(line));
  const key = (lines: readonly PayslipDraftLine[]) => lines.map((line) => `${line.itemId}:${line.amountMinor}`).sort().join();
  const leave = leavePayOf(employee, period);
  if (key(mine) === key(current)) return { pay, leave, changed: null };
  // Unpaid leave comes off the salary the draft pays, for the days it pays ("10 of 31 days"), not off the new one.
  const payMinor = mine.reduce((sum, line) => (line.type === "earnings" ? sum + line.amountMinor : sum), 0);
  const all = daysInPeriod(period);
  const days = Number(mine.map((line) => /\((\d+) of \d+ days\)$/.exec(line.description)?.[1]).find(Boolean) ?? all) || all;
  return {
    pay, leave: { days, payMinor, monthlyMinor: Math.round((payMinor * all) / days) },
    changed: { pay: [...current, ...pay.filter((line) => !isSalary(line))], leave },
  };
}

/** What posted payslips of a month took back of each advance, and what was owed before each. */
function monthDeductions(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], period: string) {
  const rows = sqlite.prepare(`
    SELECT p.id AS payslipId, a.id, a.advance_number AS advanceNumber, a.date, a.amount_minor AS amountMinor, SUM(l.amount_minor) AS deductionMinor,
      a.amount_minor
        - COALESCE((SELECT SUM(e.amount_minor) FROM payslip_lines e INNER JOIN payslips q ON q.id = e.payslip_id AND q.document_status = 'posted'
            WHERE e.advance_id = a.id AND q.id <> p.id AND (q.period, q.date, q.rowid) < (p.period, p.date, p.rowid)), 0)
        - COALESCE((SELECT SUM(r.amount_minor) FROM employee_advance_repayments r WHERE r.advance_id = a.id AND r.document_status = 'posted' AND r.date <= p.date), 0) AS balanceMinor
    FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id INNER JOIN employee_advances a ON a.id = l.advance_id
    WHERE p.period = ? AND p.document_status = 'posted' GROUP BY p.id, a.id ORDER BY a.date, a.rowid
  `).all(period) as (PayRunAdvance & { payslipId: string })[];
  const byPayslip = new Map<string, PayRunAdvance[]>();
  for (const { payslipId, ...advance } of rows) byPayslip.set(payslipId, [...(byPayslip.get(payslipId) ?? []), advance]);
  return byPayslip;
}

/** The payslip with the month's salary, if there is one: a bonus paid apart leaves the salary still to be made. */
function salaryPayslip(employee: EmployeeRecord, payslips: readonly MonthPayslip[], linesOf: ReadonlyMap<string, StoredLine[]>, items: readonly PayslipItemRecord[]) {
  const variable = new Set(items.filter((item) => item.isVariable).map((item) => item.id));
  return payslips.find((payslip) => holdsSalary(employee, linesOf.get(payslip.id) ?? [], variable));
}

/** Everyone employed in the month, and anyone else with their salary for it on a payslip. */
export function getPayRun(businessId: string, userId: string, period: string): PayRun {
  assertMutationPermission(businessId, userId, "payroll", "view");
  if (!isPeriod(period)) throw new Error("Choose a month.");
  const { sqlite } = getBusinessDb(businessId, userId);
  const items = readPayslipItems(sqlite, { activeOnly: true });
  const columns = items.filter((item) => item.isVariable).map(({ id, name, type, kind }): PayRunColumn => ({ itemId: id, name, type, unit: kind === "unpaid_leave" ? "days" : "amount" }));
  const inColumn = columnOf(items);
  const { byEmployee, linesOf } = readMonth(sqlite, period);
  const advancesOf = new Map<string, OpenAdvance[]>();
  for (const advance of openAdvances(sqlite, { period })) advancesOf.set(advance.employeeId, [...(advancesOf.get(advance.employeeId) ?? []), advance]);

  const taken = monthDeductions(sqlite, period);

  const salaryOf = new Map(readEmployees(sqlite).map((employee) => [employee, salaryPayslip(employee, byEmployee.get(employee.id) ?? [], linesOf, items)]));
  const rows = [...salaryOf].filter(([employee, payslip]) => payslip
    || (employee.isActive && (!employee.joiningDate || employee.joiningDate <= periodEnd(period)) && (!employee.leavingDate || employee.leavingDate >= periodStart(period))))
    .map(([employee, payslip]): PayRunRow => {
      const own = payslip ? linesOf.get(payslip.id) ?? [] : [];
      const draft = payslip ? draftPay(employee, period, own.filter((line) => !line.advanceId && !inColumn(line)), inColumn) : null;
      const normal = payslip ? [] : salaryLines(employee, period);
      const pay = draft?.pay ?? normal.filter((line) => !inColumn(line));
      const changed = payslip?.status === "draft" ? draft!.changed : null;
      const figures = (lines: readonly PayslipDraftLine[]) => ({ salaryMinor: netOf(lines), wageMinor: wageOf(lines).wageMinor, fixedDeductionsMinor: wageOf(lines).deductionsMinor });
      const extras: Record<string, number> = {};
      let unpaidDaysMicros = 0;
      // Normal pay that changes every month starts in its column.
      for (const line of payslip ? own : normal) {
        if (line.advanceId || !inColumn(line)) continue;
        extras[line.itemId!] = (extras[line.itemId!] ?? 0) + line.amountMinor;
        unpaidDaysMicros += line.quantityMicros ?? 0;
      }
      // A posted payslip shows what it took back, a draft what it is to take back, and no payslip what is due.
      const open = advancesOf.get(employee.id) ?? [];
      const due = new Map<string, number>();
      for (const line of payslip ? own : advanceLines(open, pay, undefined)) if (line.advanceId) due.set(line.advanceId, (due.get(line.advanceId) ?? 0) + line.amountMinor);
      const advances = payslip && payslip.status !== "draft" ? taken.get(payslip.id) ?? []
        : open.map(({ id, advanceNumber, date, amountMinor, balanceMinor }) => ({ id, advanceNumber, date, amountMinor, balanceMinor, deductionMinor: due.get(id) ?? 0 }));
      const partial = payslip ? null : /\((\d+ of \d+ days)\)$/.exec(pay.find((line) => line.type === "earnings")?.description ?? "")?.[1] ?? null;
      return {
        employeeId: employee.id, name: employee.name, code: employee.code, department: employee.departmentName, payMethod: employee.payMethod,
        payslip: payslip ? { id: payslip.id, number: payslip.number, status: payStatusOf(payslip.status, payslip.netMinor, payslip.paidMinor), netMinor: payslip.netMinor, balanceMinor: payslip.status === "posted" ? payslip.netMinor - payslip.paidMinor : 0 } : null,
        otherPayslips: (byEmployee.get(employee.id)?.length ?? 0) - (payslip ? 1 : 0),
        ...figures(pay),
        newSalary: changed ? { ...figures(changed.pay), leave: changed.leave } : null,
        ownDate: ownDateOf(employee, period, payslip),
        seen: seenOf(payslip),
        note: partial,
        extras,
        unpaidDaysMicros,
        leave: draft?.leave ?? leavePayOf(employee, period),
        advances,
      };
    });
  // Drafts made for another day keep it, when everyone still to be posted has one for that day.
  const dated = new Set(rows.filter((row) => row.salaryMinor > 0 && !row.ownDate).map((row) => row.employeeId));
  const open = [...salaryOf].filter(([employee, payslip]) => dated.has(employee.id) && (!payslip || payslip.status === "draft"));
  const dates = new Set(open.map(([, payslip]) => payslip?.date ?? periodEnd(period)));
  return { period, date: dates.size === 1 ? [...dates][0] : periodEnd(period), dueOn: wagesDueOn(period), columns, rows };
}

export type PayRunResult = { created: number; updated: number; posted: number; payslipIds: string[] };

/**
 * Makes or updates the payslips of the given employees, all or none, on the
 * date of the run. A draft keeps the lines this screen does not show; posted
 * payslips are left alone.
 */
export function savePayRun(businessId: string, userId: string, input: PayRunInput): PayRunResult {
  assertMutationPermission(businessId, userId, "payroll", "create");
  const data = payRunInputSchema.parse(input);
  if (data.post) assertMutationPermission(businessId, userId, "payroll", "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  const result: PayRunResult = { created: 0, updated: 0, posted: 0, payslipIds: [] };
  sqlite.transaction(() => {
    const items = new Map(readPayslipItems(sqlite, { activeOnly: true }).map((item) => [item.id, item]));
    const advanceItem = [...items.values()].find((item) => item.kind === "advance");
    const leaveItem = [...items.values()].find((item) => item.kind === "unpaid_leave" && item.isVariable);
    const inColumn = columnOf([...items.values()]);
    const employees = new Map(readEmployees(sqlite).map((employee) => [employee.id, employee]));
    const { byEmployee, linesOf } = readMonth(sqlite, data.period);
    const advances = new Map(openAdvances(sqlite, { period: data.period }).map((advance) => [advance.id, advance]));
    for (const row of data.rows) {
      const employee = employees.get(row.employeeId);
      if (!employee) throw new Error("An employee in this pay run no longer exists. Open the month again.");
      // Changing a draft needs the right to edit; savePayslip checks it.
      const payslip = salaryPayslip(employee, byEmployee.get(employee.id) ?? [], linesOf, [...items.values()]);
      if (row.seen !== undefined && row.seen !== seenOf(payslip)) throw new Error(`The payslip of ${employee.name} was changed by someone else in the meantime. Open the month again to see it.`);
      if (payslip && payslip.status !== "draft") throw new Error(`${employee.name} already has a posted payslip for this month (${payslip.number}).`);
      const own = payslip ? linesOf.get(payslip.id) ?? [] : [];
      const draft = payslip ? draftPay(employee, data.period, own.filter((line) => !line.advanceId && !inColumn(line)), inColumn) : null;
      const chosen = row.newSalary && draft?.changed ? draft.changed : draft;
      const pay: readonly PayslipDraftLine[] = chosen?.pay ?? salaryLines(employee, data.period).filter((line) => !inColumn(line));
      if (leaveItem && row.extras[leaveItem.id]) throw new Error("Unpaid leave is entered in days.");
      const extras = Object.entries(row.extras).filter(([, amountMinor]) => amountMinor > 0).map(([itemId, amountMinor]): PayslipDraftLine => {
        const item = items.get(itemId);
        if (!item) throw new Error("A payslip item in this pay run is no longer active. Open the month again.");
        // The wording and account of a line written by hand ("Overtime, 12 hours") stay when only its amount changes.
        const before = own.filter((line) => line.itemId === itemId && !line.advanceId);
        const kept = before.length === 1 ? before[0] : null;
        return { itemId, itemKind: item.kind, type: item.type, description: kept?.description ?? item.name, accountId: kept?.accountId ?? item.accountId, amountMinor, quantityMicros: null, advanceId: null };
      });
      if (row.unpaidDaysMicros > 0) {
        if (!leaveItem) throw new Error("The payslip item for unpaid leave is not active. Open the month again.");
        const days = row.unpaidDaysMicros / 1_000_000;
        // Days nobody touched keep the amount and wording they were given on the payslip.
        const before = own.filter((line) => line.itemId === leaveItem.id && inColumn(line));
        const kept = before.length === 1 && before[0].quantityMicros === row.unpaidDaysMicros && !row.newSalary ? before[0] : null;
        extras.push(kept ?? {
          itemId: leaveItem.id, itemKind: leaveItem.kind, type: leaveItem.type, description: `${leaveItem.name} (${days} ${days === 1 ? "day" : "days"})`, accountId: leaveItem.accountId,
          amountMinor: unpaidLeaveMinor(chosen?.leave ?? leavePayOf(employee, data.period), days), quantityMicros: row.unpaidDaysMicros, advanceId: null,
        });
      }
      const taken = Object.entries(row.advances).filter(([, amountMinor]) => amountMinor > 0).map(([advanceId, amountMinor]): PayslipDraftLine => {
        const advance = advances.get(advanceId);
        if (!advance) throw new Error(`An advance of ${employee.name} has nothing left to deduct. Open the month again.`);
        return { itemId: advanceItem?.id ?? null, itemKind: "advance", type: "deduction", description: `Advance ${advance.advanceNumber}`, accountId: advance.accountId, amountMinor, quantityMicros: null, advanceId };
      });
      const lines = [...pay, ...extras, ...taken].sort((a, b) => Number(a.type === "deduction") - Number(b.type === "deduction"));
      if (!lines.some((line) => line.type === "earnings")) throw new Error(`${employee.name} has no salary set. Add it on the employee, or untick them.`);
      if (netOf(lines) < 0) throw new Error(`The deductions of ${employee.name} are more than the pay.`);
      const id = savePayslip(businessId, userId, { id: payslip?.id, employeeId: employee.id, period: data.period, date: ownDateOf(employee, data.period, payslip) ?? data.date, notes: payslip ? readNotes(sqlite, payslip.id) : null, lines });
      if (payslip) result.updated += 1;
      else result.created += 1;
      if (data.post) {
        postPayslipToLedger(businessId, userId, id);
        result.posted += 1;
      }
      result.payslipIds.push(id);
    }
  }).immediate();
  return result;
}

const readNotes = (sqlite: ReturnType<typeof getBusinessDb>["sqlite"], payslipId: string) =>
  (sqlite.prepare("SELECT notes FROM payslips WHERE id = ?").get(payslipId) as { notes: string | null }).notes;
