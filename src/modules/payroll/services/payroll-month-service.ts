import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { addMinor } from "@/modules/accounting/calculations/money";
import { getClosedUpTo } from "@/modules/accounting/services/financial-lock-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { getBaseCurrency } from "@/modules/currency/currency";
import { overtimeMinor } from "../overtime";
import { payrollEntriesInputSchema, payrollMonthInputSchema, type PayMethod, type PayrollEntriesInput, type PayrollMonthInput } from "../payroll-input";
import { deductionNote, wageOf, type LeavePay } from "../payroll-rules";
import { paidTooMuchText } from "../paid-too-much-text";
import { daysEmployed, daysInPeriod, isPeriod, openDate, payslipDate, periodEnd, periodLabel, periodStart, shiftPeriod } from "../payroll-periods";
import { openAdvances, type OpenAdvance } from "./advance-service";
import { readCorrections, readPaidTooMuch, type PaidTooMuch } from "./corrections";
import { readEmployees, type EmployeeRecord } from "./employee-service";
import { postGratuityAccrual, previewGratuityAccrual, type GratuityAccrualPreview } from "./gratuity-accrual-service";
import { leaveNotesOf, recordedUnpaidLeave } from "./leave-service";
import { basicOf, holdsSalary, itemOfKind, leavePayOf, monthLines, netOf, overtimeWithoutAmount, paidApartBy, payLines, recordedDays, type PayslipDraftLine } from "./pay-lines";
import { readPayslipItems, type PayslipItemRecord } from "./payslip-item-service";
import { groupByEmployee, readEntries } from "./payroll-entries";
import { payslipPaidSql } from "./payroll-sql";
import { payStatusOf, postPayslipToLedger, savePayslip, type PayslipPayStatus, type PayslipStatus } from "./payslip-service";
import { holdsUnpaidDays } from "./unpaid-days";

/**
 * A month of payslips for everyone. Until someone's payslip is made, their
 * pay is worked out when the page opens: the salary valid for the month, what
 * was typed for it (payroll_entries), unpaid leave, and the advances due. So a
 * raise, a new advance or a day of leave is always in it. Posting makes
 * ordinary payslips (payslip-service.ts) of exactly those lines.
 */

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

export type MonthRowStatus = "not_made" | "no_salary" | Exclude<PayslipPayStatus, "void">;
export type MonthRow = {
  /** The employee, or the payslip on a row for a further payslip of theirs (a bonus paid apart, a final settlement). */
  id: string;
  isExtra: boolean;
  employeeId: string;
  name: string;
  code: string | null;
  designation: string | null;
  departmentId: string | null;
  department: string | null;
  payMethod: PayMethod;
  status: MonthRowStatus;
  payslip: { id: string; number: string; date: string } | null;
  /** The employee has no salary valid in the month. */
  hasNoSalary: boolean;
  /** Paid by WPS, without the details the bank's file needs. */
  lacksWpsDetails: boolean;
  salaryMinor: number;
  /** Everything earned on top of the salary. */
  additionsMinor: number;
  /** All deductions, advances among them. */
  deductionsMinor: number;
  advancesMinor: number;
  netMinor: number;
  toPayMinor: number;
  /** Net pay of the month before; null when there was none. */
  lastNetMinor: number | null;
  /** Payslip item → amount, for the items that change every month. */
  items: Record<string, number>;
  /** The same for hours of overtime, in millionths. */
  hours: Record<string, number>;
  /** What an hour of overtime is worked out on. */
  basicMinor: number;
  unpaidDaysMicros: number;
  /** "17 of 31 days" for someone who joined or left in the month. */
  days: string | null;
  /** Something to look at: before posting, or on a posted payslip that pays days after the last working day (`tooMuch`). */
  note: string | null;
  tooMuch: PaidTooMuch | null;
};
export type MonthItem = { id: string; name: string; type: "earnings" | "deduction"; unit: "amount" | "days" | "hours"; /** Of overtime (overtime.ts). */ rateBasisPoints: number | null };
export type PayrollMonth = { period: string; /** Offered for its payslips. */ date: string; /** The books are closed up to this day. */ lockDate: string | null; items: MonthItem[]; rows: MonthRow[] };

type StoredPayslip = { id: string; employeeId: string; number: string; date: string; status: PayslipStatus; netMinor: number; paidMinor: number; /** On a final payslip. */ lastDay: string | null; lines: PayslipDraftLine[] };

function readPayslips(sqlite: Sqlite, period: string, employeeId?: string) {
  const one = employeeId ? "AND p.employee_id = @employee" : "";
  const params = { period, ...(employeeId ? { employee: employeeId } : {}) };
  const payslips = (sqlite.prepare(`
    SELECT p.id, p.employee_id AS employeeId, p.payslip_number AS number, p.date, p.document_status AS status, p.net_amount_minor AS netMinor, p.last_day AS lastDay, ${payslipPaidSql("p")} AS paidMinor
    FROM payslips p WHERE p.period = @period AND p.document_status <> 'void' ${one} ORDER BY p.rowid
  `).all(params) as Omit<StoredPayslip, "lines">[]).map((payslip): StoredPayslip => ({ ...payslip, lines: [] }));
  const byId = new Map(payslips.map((payslip) => [payslip.id, payslip]));
  for (const { payslipId, ...line } of sqlite.prepare(`
    SELECT l.payslip_id AS payslipId, l.item_id AS itemId, i.kind AS itemKind, l.type, l.description, l.account_id AS accountId, l.amount_minor AS amountMinor, l.quantity_micros AS quantityMicros, l.advance_id AS advanceId, l.corrects_period AS correctsPeriod
    FROM payslip_lines l INNER JOIN payslips p ON p.id = l.payslip_id AND p.period = @period AND p.document_status <> 'void' ${one} LEFT JOIN payslip_items i ON i.id = l.item_id ORDER BY l.position
  `).all(params) as (PayslipDraftLine & { payslipId: string })[]) byId.get(payslipId)?.lines.push(line);
  return groupByEmployee(payslips);
}
/** By the dates alone once there is a leaving date, so nobody drops out of a month still to be paid. */
const isEmployed = (employee: EmployeeRecord, period: string) =>
  (employee.isActive || employee.leavingDate !== null) && (!employee.joiningDate || employee.joiningDate <= periodEnd(period)) && (!employee.leavingDate || employee.leavingDate >= periodStart(period));

/** Everything a month is worked out from, read once for all its employees. */
function readMonth(sqlite: Sqlite, period: string, employeeId?: string) {
  const items = readPayslipItems(sqlite);
  const variable = new Set(items.filter((item) => item.isVariable).map((item) => item.id));
  const payslips = readPayslips(sqlite, period, employeeId);
  const entries = readEntries(sqlite, period, employeeId);
  const recorded = recordedUnpaidLeave(sqlite, { since: period, until: period, employeeId });
  const leaveNoteOf = leaveNotesOf(sqlite, period, employeeId);
  const corrections = readCorrections(sqlite, period, { employeeId });
  const advances = groupByEmployee(openAdvances(sqlite, { period, employeeId }));
  const last = new Map((sqlite.prepare("SELECT employee_id AS id, SUM(net_amount_minor) AS net FROM payslips WHERE period = ? AND document_status = 'posted' GROUP BY employee_id").all(shiftPeriod(period, -1)) as { id: string; net: number }[]).map((row) => [row.id, row.net]));
  const employees = readEmployees(sqlite, { period }).filter((employee) => !employeeId || employee.id === employeeId);
  const extras: { employee: EmployeeRecord; payslip: StoredPayslip }[] = [];
  const people = employees.flatMap((record) => {
    const own = payslips.get(record.id) ?? [];
    const payslip = own.find((entry) => holdsSalary(record, entry.lines, variable));
    // Paid on another payslip of the month already: not a second time here.
    const others = own.filter((entry) => entry !== payslip);
    // A final payslip still to be posted says when they leave; from then on the date is on the employee.
    const lastDay = others.find((entry) => entry.lastDay)?.lastDay ?? record.leavingDate;
    const employee = lastDay === record.leavingDate ? record : { ...record, leavingDate: lastDay };
    extras.push(...others.map((entry) => ({ employee, payslip: entry })));
    const { difference, earlier } = corrections.get(employee.id) ?? {};
    return payslip || isEmployed(employee, period)
      ? [{
          employee, payslip, advances: advances.get(employee.id) ?? [], leaveNote: leaveNoteOf(employee.id),
          pay: { employee, period, items, entries: entries.get(employee.id), leaveMicros: recorded(employee.id, period, employee.leavingDate), difference, earlier, paidApart: new Set(others.flatMap((entry) => paidApartBy(entry.lines))) },
        }]
      : [];
  });
  const tooMuch = new Map([...readPaidTooMuch(sqlite, { employeeId }).values()].flat().map((entry) => [entry.payslipId, entry]));
  return { items, variable, people, extras, last, tooMuch };
}
type Month = ReturnType<typeof readMonth>;
type Person = Month["people"][number];

/** What a hand-made draft does not say yet: the salary changed, or something was entered for the month, after it was made. */
function draftNote({ employee, payslip, pay, advances }: Person) {
  const has = new Map<string, number>();
  for (const line of payslip!.lines) if (line.itemId && !line.correctsPeriod) has.set(line.itemId, (has.get(line.itemId) ?? 0) + line.amountMinor);
  const salary = new Set(employee.payItems.map((item) => item.itemId));
  const tookBackMinor = -netOf(payslip!.lines.filter((line) => line.correctsPeriod && line.correctsPeriod !== pay.period));
  const missing = [
    // What earlier months are still owed counts the lines of this draft already: whatever is left came later.
    ...payLines({ ...pay, tookBackMinor }).filter((line) => line.itemId && (line.correctsPeriod || (has.get(line.itemId) !== line.amountMinor && (salary.has(line.itemId) || !has.has(line.itemId))))).map((line) => line.description),
    ...advances.filter((advance) => advance.proposedMinor > 0 && !payslip!.lines.some((line) => line.advanceId === advance.id)).map((advance) => `Advance ${advance.advanceNumber}`),
  ];
  return missing.length ? `This draft was made before these changes: ${missing.join(", ")}.` : null;
}

/** The figures of a row from its lines; what is not the salary is an addition. */
function figuresOf(employee: EmployeeRecord, lines: readonly PayslipDraftLine[], month: Month) {
  const salary = new Set(employee.payItems.filter((item) => !month.variable.has(item.itemId)).map((item) => item.itemId));
  const isSalary = (line: PayslipDraftLine) => line.type === "earnings" && (line.itemKind === "basic" || !line.itemId || salary.has(line.itemId));
  const sum = (matches: (line: PayslipDraftLine) => boolean) => addMinor(lines.filter(matches).map((line) => line.amountMinor));
  const items: Record<string, number> = {}, hours: Record<string, number> = {};
  for (const line of lines) {
    if (!line.itemId || line.advanceId || line.correctsPeriod || !month.variable.has(line.itemId)) continue;
    items[line.itemId] = (items[line.itemId] ?? 0) + line.amountMinor;
    if (line.itemKind === "overtime" && line.quantityMicros) hours[line.itemId] = (hours[line.itemId] ?? 0) + line.quantityMicros;
  }
  return {
    salaryMinor: sum(isSalary), additionsMinor: sum((line) => line.type === "earnings" && !isSalary(line)), deductionsMinor: sum((line) => line.type === "deduction"), advancesMinor: sum((line) => Boolean(line.advanceId)),
    items, hours, basicMinor: basicOf(employee.payItems), unpaidDaysMicros: lines.filter(holdsUnpaidDays).reduce((days, line) => days + (line.type === "deduction" ? line.quantityMicros ?? 0 : -(line.quantityMicros ?? 0)), 0),
  };
}
const whoOf = (employee: EmployeeRecord) => ({
  employeeId: employee.id, name: employee.name, code: employee.code, designation: employee.designation, departmentId: employee.departmentId, department: employee.departmentName, payMethod: employee.payMethod,
  hasNoSalary: employee.payItems.length === 0, lacksWpsDetails: employee.payMethod === "wps" && !(employee.iban && employee.bankRoutingCode && employee.molPersonId),
});
const tooMuchOf = (payslip: StoredPayslip | undefined, month: Month, money: (minor: number) => string) => {
  const tooMuch = (payslip && month.tooMuch.get(payslip.id)) ?? null;
  return { tooMuch, note: tooMuch && paidTooMuchText(tooMuch, money) };
};
const payslipOf = (payslip: StoredPayslip) => ({
  payslip: { id: payslip.id, number: payslip.number, date: payslip.date }, status: payStatusOf(payslip.status, payslip.netMinor, payslip.paidMinor) as MonthRowStatus,
  netMinor: payslip.netMinor, toPayMinor: payslip.status === "posted" ? payslip.netMinor - payslip.paidMinor : 0,
});

/** What to look at before posting, or null. */
function noteOf(person: Person, lines: readonly PayslipDraftLine[], netMinor: number, period: string, money: (minor: number) => string) {
  const { employee, payslip, pay } = person;
  if (netMinor < 0) return "The deductions are more than the pay.";
  const law = deductionNote(wageOf(lines, period), employee.payMethod);
  if (payslip) return draftNote(person) ?? law;
  if (employee.payItems.length === 0) return employee.firstSalary ? `The salary starts in ${periodLabel(employee.firstSalary)}.` : lines.length ? "No salary is set: only what was typed is paid." : "No salary is set.";
  if (employee.leavingDate && employee.leavingDate <= periodEnd(period)) return `Last working day ${formatDate(employee.leavingDate)}. The final payslip with gratuity and unused leave is made under End of service.`;
  if (pay.difference?.overpaidMinor) return `A later payslip already paid ${money(pay.difference.overpaidMinor)} of salary difference for this month. Take it off here if it should not be paid twice.`;
  return law;
}

function rowOf(person: Person, month: Month, period: string, money: (minor: number) => string): MonthRow {
  const { employee, payslip } = person;
  const lines = payslip?.lines ?? monthLines(person.pay, person.advances);
  const netMinor = payslip?.netMinor ?? netOf(lines);
  const worked = payslip ? null : daysEmployed(period, employee.joiningDate, employee.leavingDate);
  return {
    ...whoOf(employee), id: employee.id, isExtra: false,
    ...tooMuchOf(payslip, month, money), ...(payslip ? payslipOf(payslip) : { payslip: null, status: lines.some((line) => line.type === "earnings") ? "not_made" as const : "no_salary" as const, netMinor, toPayMinor: 0 }),
    ...figuresOf(employee, lines, month),
    lastNetMinor: month.last.get(employee.id) ?? null, days: worked === null ? null : `${worked} of ${daysInPeriod(period)} days`,
    ...(payslip && payslip.status !== "draft" ? {} : { note: [noteOf(person, lines, netMinor, period, money), ...overtimeWithoutAmount(person.pay).filter(({ itemId }) => !lines.some((line) => line.itemId === itemId)).map(({ text }) => text), person.leaveNote].filter(Boolean).join(" ") || null }),
  };
}

/** A further payslip of the month, beside the one with the salary. */
const extraRowOf = ({ employee, payslip }: Month["extras"][number], month: Month, money: (minor: number) => string): MonthRow => ({
  ...whoOf(employee), id: payslip.id, isExtra: true, ...payslipOf(payslip), ...tooMuchOf(payslip, month, money), ...figuresOf(employee, payslip.lines, month), lastNetMinor: null, days: null,
});

const moneyOf = (sqlite: Sqlite) => { const currency = getBaseCurrency(sqlite); return (minor: number) => formatMoney(minor, currency.code, currency.minor_unit); };

const monthItem = ({ id, name, type, kind, rateBasisPoints }: PayslipItemRecord): MonthItem => ({ id, name, type, unit: kind === "unpaid_leave" ? "days" : rateBasisPoints ? "hours" : "amount", rateBasisPoints });
const monthItems = (items: readonly PayslipItemRecord[]) => items.filter((item) => item.isVariable && item.isActive).map(monthItem);

/** Everyone employed in the month, and anyone else with their salary for it on a payslip. */
export function getPayrollMonth(businessId: string, userId: string, period: string): PayrollMonth {
  assertMutationPermission(businessId, userId, "payroll", "view");
  if (!isPeriod(period)) throw new Error("Choose a month.");
  const { sqlite } = getBusinessDb(businessId, userId);
  const month = readMonth(sqlite, period);
  const money = moneyOf(sqlite);
  const extras = groupByEmployee(month.extras.map((extra) => ({ ...extra, employeeId: extra.employee.id })));
  const rows = month.people.flatMap((person) => {
    const own = (extras.get(person.employee.id) ?? []).map((extra) => extraRowOf(extra, month, money));
    extras.delete(person.employee.id);
    return [rowOf(person, month, period, money), ...own];
  });
  // Someone who left may still have a payslip in the month.
  // An advance can only be taken back by a payslip of its day or later.
  const lastAdvance = month.people.flatMap(({ payslip, pay, advances }) => (payslip ? [] : advances.filter((advance) => (pay.entries?.advances.get(advance.id) ?? advance.proposedMinor) > 0).map((advance) => advance.date))).sort().at(-1);
  const [today, lockDate] = [getBusinessTodayIso(), getClosedUpTo(businessId, userId)];
  return { period, lockDate, date: openDate(payslipDate(period, today, lastAdvance), today, lockDate), items: monthItems(month.items), rows: [...rows, ...[...extras.values()].flat().map((extra) => extraRowOf(extra, month, money))] };
}

/** One employee's row of a month, for their settlement; null when they are not paid in it. */
export function readMonthRow(sqlite: Sqlite, employeeId: string, period: string): MonthRow | null {
  const month = readMonth(sqlite, period, employeeId);
  const [person] = month.people;
  return person ? rowOf(person, month, period, moneyOf(sqlite)) : null;
}

/**
 * The month payroll is at: the one before this one while it is still being
 * finished in the first half of a month, this one otherwise.
 */
export function workingPeriod(businessId: string, userId: string, today: string) {
  const [current, before] = [today.slice(0, 7), shiftPeriod(today.slice(0, 7), -1)];
  if (Number(today.slice(8, 10)) > 15) return current;
  const { sqlite } = getBusinessDb(businessId, userId);
  const started = sqlite.prepare("SELECT 1 FROM payslips WHERE period IN (?, ?) AND document_status <> 'void' LIMIT 1").get(before, shiftPeriod(before, -1));
  return started && getPayrollMonth(businessId, userId, before).rows.some((row) => row.status === "not_made" || row.status === "draft") ? before : current;
}

export type MonthPayBox = MonthItem & { amountMinor: number; /** Of overtime, in millionths. */ hoursMicros: number; note: string | null };
export type MonthPayAdvance = Pick<OpenAdvance, "id" | "advanceNumber" | "date" | "amountMinor" | "balanceMinor"> & { deductionMinor: number };
export type MonthPayDetail = {
  row: MonthRow;
  /** Lines that are not typed here: the salary, and all of a payslip already made. */
  lines: { type: "earnings" | "deduction"; description: string; amountMinor: number }[];
  /** What can be typed for the month; empty once a payslip is made. */
  boxes: MonthPayBox[];
  unpaidDaysMicros: number;
  /** What unpaid days are taken from. */
  leave: LeavePay;
  advances: MonthPayAdvance[];
  /** Other payslip items that can be added. */
  more: MonthItem[];
};

/** One person's pay for a month, for the panel it is typed in. */
export function getMonthPay(businessId: string, userId: string, employeeId: string, period: string): MonthPayDetail {
  assertMutationPermission(businessId, userId, "payroll", "view");
  if (!isPeriod(period)) throw new Error("Choose a month.");
  const { sqlite } = getBusinessDb(businessId, userId);
  const month = readMonth(sqlite, period, employeeId);
  const [person] = month.people;
  if (!person) throw new Error("This employee is not paid in this month.");
  const row = rowOf(person, month, period, moneyOf(sqlite));
  const leave = leavePayOf(person.employee, period);
  if (person.payslip) {
    return { row, lines: person.payslip.lines.map(({ type, description, amountMinor }) => ({ type, description, amountMinor })), boxes: [], unpaidDaysMicros: 0, leave, advances: [], more: [] };
  }
  const lines = monthLines(person.pay, person.advances);
  const typed = person.pay.entries?.items;
  const differenceItem = itemOfKind(month.items, "salary_difference");
  const free = month.items.filter((item) => !person.pay.paidApart?.has(item.id));
  const boxOf = (item: MonthItem): MonthPayBox => ({ ...item, amountMinor: addMinor(lines.filter((line) => line.itemId === item.id && !line.advanceId && !line.correctsPeriod).map((line) => line.amountMinor)), hoursMicros: typed?.get(item.id)?.hoursMicros ?? 0, note: typed?.get(item.id)?.note ?? (item.id === differenceItem?.id ? person.pay.difference?.label : null) ?? null });
  const shown = monthItems(free);
  // A salary difference can be changed or left for later like anything typed.
  const added = free.filter((item) => (typed?.has(item.id) || (item.id === differenceItem?.id && person.pay.difference?.amountMinor)) && !shown.some((box) => box.id === item.id)).map(monthItem);
  const boxes = [...shown, ...added].map(boxOf);
  const inBox = new Set(boxes.map((box) => box.id));
  const normal = new Set(person.employee.payItems.map((item) => item.itemId));
  return {
    row, leave, boxes,
    lines: lines.filter((line) => !line.advanceId && (line.correctsPeriod || !inBox.has(line.itemId!))).map(({ type, description, amountMinor }) => ({ type, description, amountMinor })),
    unpaidDaysMicros: lines.find((line) => line.itemKind === "unpaid_leave" && !line.correctsPeriod)?.quantityMicros ?? 0,
    advances: person.advances.map(({ id, advanceNumber, date, amountMinor, balanceMinor }) => ({ id, advanceNumber, date, amountMinor, balanceMinor, deductionMinor: lines.find((line) => line.advanceId === id)?.amountMinor ?? 0 })),
    // Gratuity belongs to a final payslip, an advance to its own document.
    more: free.filter((item) => item.isActive && !inBox.has(item.id) && !normal.has(item.id) && !["basic", "gratuity", "advance"].includes(item.kind ?? "")).map(monthItem),
  };
}

/** Keeps what was typed for a month. An amount the app works out by itself anyway is not kept, so it goes on following the salary, the leave and the advances. */
export function saveEntries(businessId: string, userId: string, input: PayrollEntriesInput) {
  assertMutationPermission(businessId, userId, "payroll", "create");
  const data = payrollEntriesInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const month = readMonth(sqlite, data.period, data.rows.length === 1 ? data.rows[0].employeeId : undefined);
    const people = new Map(month.people.map((person) => [person.employee.id, person]));
    const itemOf = new Map(month.items.map((item) => [item.id, item]));
    const leaveItem = itemOfKind(month.items, "unpaid_leave");
    const now = new Date().toISOString();
    const drop = { item: sqlite.prepare("DELETE FROM payroll_entries WHERE period = ? AND employee_id = ? AND item_id = ?"), advance: sqlite.prepare("DELETE FROM payroll_entries WHERE period = ? AND employee_id = ? AND advance_id = ?") };
    const add = sqlite.prepare("INSERT INTO payroll_entries (id, employee_id, period, item_id, advance_id, amount_minor, quantity_micros, note, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const keep = (employeeId: string, entry: { itemId?: string; advanceId?: string; amountMinor?: number; /** Days or hours, in millionths. */ quantity?: number | null; note?: string | null }) =>
      add.run(randomUUID(), employeeId, data.period, entry.itemId ?? null, entry.advanceId ?? null, entry.amountMinor ?? 0, entry.quantity ?? null, entry.note ?? null, userId, now, now);
    for (const row of data.rows) {
      const person = people.get(row.employeeId);
      if (!person) throw new Error("An employee is not paid in this month. Open the month again.");
      const { employee, payslip, pay } = person;
      if (payslip) throw new Error(`${employee.name} already has ${payslip.status === "draft" ? "a draft payslip" : "a payslip"} for ${periodLabel(data.period)} (${payslip.number}). Edit that one.`);
      const fixed = new Map(payLines({ ...pay, entries: undefined }).filter((line) => !line.correctsPeriod).map((line) => [line.itemId, line.amountMinor]));
      for (const [itemId, { note, ...typed }] of Object.entries(row.items)) {
        const item = itemOf.get(itemId);
        // Without a basic salary the screens ask for the amount only: hours typed before stay beside it.
        const hoursMicros = typed.hoursMicros ?? (typed.amountMinor > 0 && !basicOf(employee.payItems) ? pay.entries?.items.get(itemId)?.hoursMicros : null);
        const isPaid = typed.amountMinor > 0 || Boolean(hoursMicros);
        if (isPaid && pay.paidApart?.has(itemId)) throw new Error(`${item?.name} is on another payslip of ${employee.name} for ${periodLabel(data.period)} already. Change it there.`);
        if (!item || (!item.isActive && !pay.entries?.items.has(itemId))) throw new Error("A payslip item is no longer active. Open the month again.");
        if (item.kind === "unpaid_leave") throw new Error("Unpaid leave is entered in days.");
        if (item.kind === "advance" || item.kind === "gratuity" || item.kind === "basic") throw new Error(`${item.name} can't be typed for a month.`);
        if (hoursMicros && !item.rateBasisPoints) throw new Error(`${item.name} is no overtime: enter an amount.`);
        const worth = hoursMicros ? overtimeMinor(basicOf(employee.payItems), hoursMicros, item.rateBasisPoints!) : 0;
        if (hoursMicros && !worth && !typed.amountMinor) throw new Error(`${employee.name} has no basic salary for ${periodLabel(data.period)}. Enter the amount of ${item.name}.`);
        // Hours without an amount of their own go on following the salary.
        const amountMinor = hoursMicros && typed.amountMinor === worth ? 0 : typed.amountMinor;
        drop.item.run(data.period, employee.id, itemId);
        if (hoursMicros || amountMinor !== (fixed.get(itemId) ?? 0) || (note && amountMinor > 0)) keep(employee.id, { itemId, amountMinor, quantity: hoursMicros || null, note });
      }
      if (row.unpaidDaysMicros !== undefined && row.unpaidDaysMicros !== null) {
        if (!leaveItem) throw new Error("The payslip item for unpaid leave is missing. Add one under Payslip items.");
        drop.item.run(data.period, employee.id, leaveItem.id);
        if (row.unpaidDaysMicros !== recordedDays(pay.leaveMicros, employee, data.period)) keep(employee.id, { itemId: leaveItem.id, quantity: row.unpaidDaysMicros });
      }
      // What each advance would take without anything typed for it depends on the pay as it now stands.
      const entries = readEntries(sqlite, data.period, employee.id).get(employee.id);
      const typed = new Map([...entries?.advances ?? []].filter(([id]) => !(id in row.advances)));
      const byItself = new Map(monthLines({ ...pay, entries: entries && { ...entries, advances: typed } }, person.advances).flatMap((line) => (line.advanceId ? [[line.advanceId, line.amountMinor]] : [])));
      for (const [advanceId, amountMinor] of Object.entries(row.advances)) {
        const advance = person.advances.find((entry) => entry.id === advanceId);
        if (!advance) throw new Error(`An advance of ${employee.name} has nothing left to deduct. Open the month again.`);
        if (amountMinor > advance.balanceMinor) throw new Error(`Advance ${advance.advanceNumber} of ${employee.name} has less left than that.`);
        drop.advance.run(data.period, employee.id, advanceId);
        if (amountMinor !== (byItself.get(advanceId) ?? 0)) keep(employee.id, { advanceId, amountMinor });
      }
    }
    const [first] = data.rows;
    const one = data.rows.length === 1 ? people.get(first.employeeId)!.employee : null;
    // Pay amounts stay in payroll, not in the log.
    recordActivity(businessId, {
      userId, action: "updated", entityType: "employee", entityId: first.employeeId, entityNumber: one ? one.code || one.name : `${data.rows.length} employees`,
      summary: `Changed the pay of ${one ? `"${one.name}"` : `${data.rows.length} employees`} for ${periodLabel(data.period)}`, details: { period: data.period, employeeIds: data.rows.map((row) => row.employeeId) }, sqlite,
    });
  }).immediate();
}

export type MonthResult = { made: number; posted: number; payslipIds: string[] };

/** Makes the payslips of the given employees as the month shows them, and posts them, all or none. */
export function savePayrollMonth(businessId: string, userId: string, input: PayrollMonthInput): MonthResult {
  const data = payrollMonthInputSchema.parse(input);
  if (data.post) assertMutationPermission(businessId, userId, "payroll", "post");
  else assertMutationPermission(businessId, userId, "payroll", "create");
  const { sqlite } = getBusinessDb(businessId, userId);
  const result: MonthResult = { made: 0, posted: 0, payslipIds: [] };
  sqlite.transaction(() => {
    const month = readMonth(sqlite, data.period);
    const people = new Map(month.people.map((person) => [person.employee.id, person]));
    const extras = new Map(month.extras.map((extra) => [extra.payslip.id, extra]));
    const money = moneyOf(sqlite);
    for (const { employeeId, payslipId, netMinor } of data.rows) {
      if (payslipId) {
        // A further payslip, made by hand: only its draft can be posted here.
        const extra = extras.get(payslipId);
        if (!extra || extra.payslip.status !== "draft" || extra.payslip.netMinor !== netMinor) throw new Error("A payslip changed since this page was opened. Open the month again.");
        if (!data.post) continue;
        postPayslipToLedger(businessId, userId, payslipId);
        result.posted += 1;
        result.payslipIds.push(payslipId);
        continue;
      }
      const person = people.get(employeeId);
      if (!person) throw new Error("An employee is not paid in this month any more. Open the month again.");
      const { employee, payslip } = person;
      if (payslip && payslip.status !== "draft") throw new Error(`${employee.name} already has a posted payslip for this month (${payslip.number}).`);
      const lines = payslip?.lines ?? monthLines(person.pay, person.advances);
      const net = payslip?.netMinor ?? netOf(lines);
      if (net !== netMinor) throw new Error(`The pay of ${employee.name} changed since this page was opened, to ${money(net)}. Look at it, then post again.`);
      if (!lines.some((line) => line.type === "earnings")) throw new Error(`${employee.name} has no salary. Enter it on the employee first.`);
      if (net < 0) throw new Error(`The deductions of ${employee.name} are more than the pay.`);
      if (payslip && !data.post) continue;
      const id = payslip?.id ?? savePayslip(businessId, userId, { employeeId, period: data.period, date: data.date, lines, autoPost: data.post });
      if (payslip) postPayslipToLedger(businessId, userId, id);
      else result.made += 1;
      if (data.post) result.posted += 1;
      result.payslipIds.push(id);
    }
    if (data.post && data.setGratuityAside) postGratuityAccrual(businessId, userId, data.period);
  }).immediate();
  return result;
}

export type GratuityToSetAside = {
  amountMinor: number;
  /** Nothing was set aside before: the amount covers all their years so far. */
  isFirst: boolean;
  /** Counted towards it: what the old books had set aside. */
  heldBefore: GratuityAccrualPreview["heldBefore"];
  /** Why it can't be done with this month. */
  blocked: string | null;
};

/** What setting gratuity aside with the posting of a month would book, days of unpaid leave on its payslips included. */
export function previewMonthGratuity(businessId: string, userId: string, period: string): GratuityToSetAside {
  const preview = previewGratuityAccrual(businessId, userId, period);
  return { amountMinor: preview.totalAmountMinor, isFirst: preview.lines.every((line) => line.openingProvisionMinor === 0), heldBefore: preview.heldBefore, blocked: preview.laterPeriod ? `Gratuity for ${periodLabel(preview.laterPeriod)} is set aside already.` : preview.lockedReason };
}
